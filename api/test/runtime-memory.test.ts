import type { AppDependencies } from '../src/app.js'
import type { PlatformService } from '../src/platform/service.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import Fastify from 'fastify'
import { registerExecution } from '../src/bootstrap/execution.js'
import { createWorkerApp } from '../src/bootstrap/worker-app.js'
import { UnconfiguredProvider } from '../src/chat/provider.js'
import { MemorySessionRepository } from '../src/chat/session.js'

const bills = {} as AppDependencies['bills']

test('headless worker runs recovery, registers no HTTP routes, and closes dependencies', async () => {
  let recoveries = 0
  let claims = 0
  let closed = false
  const platform = {
    tasks: {
      recover: async () => {
        recoveries++
      },
      takeRecovery: async () => {
        claims++
        return null
      },
    },
  } as unknown as PlatformService
  const app = createWorkerApp({
    bills,
    platform,
    health: async () => ({ mysql: 'up', redis: 'disabled' }),
    close: async () => {
      closed = true
    },
  })
  try {
    await app.ready()
    assert.equal(recoveries, 1)
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(claims, 1)
    assert.equal(app.hasRoute({ method: 'GET', url: '/api/v1/health' }), false)
    assert.equal(app.hasRoute({ method: 'GET', url: '/api/v1/chat/ws' }), false)
    assert.equal(app.server.listening, false)
  } finally {
    await app.close()
  }
  assert.equal(closed, true)
})

test('idle sessions expire without another request; attached and finishing sessions survive', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  let now = 0
  const sessions = new MemorySessionRepository(1000, 100, () => now)
  const idle = sessions.create()
  const attached = sessions.create()
  attached.owner = Symbol('socket')
  const finishing = sessions.create()
  finishing.finishing = true
  const app = createWorkerApp({
    bills,
    chatSessions: sessions,
    health: async () => ({ mysql: 'up', redis: 'disabled' }),
  })
  try {
    await app.ready()
    now = 2000
    t.mock.timers.tick(60_000)
    assert.deepEqual([...sessions.all()].map((row) => row.id), [attached.id, finishing.id])
    assert.ok(![...sessions.all()].includes(idle))
  } finally {
    await app.close()
  }
  assert.equal([...sessions.all()].length, 0)
})

for (const embedded of [true, false]) {
  test(`shared API lifecycle ${embedded ? 'runs' : 'does not run'} task and memory schedulers in ${embedded ? 'embedded' : 'external'} mode`, async () => {
    let taskClaims = 0
    let memoryClaims = 0
    let closed = false
    const platform = {
      tasks: {
        recover: async () => {},
        takeRecovery: async () => {
          taskClaims++
          return null
        },
      },
      memory: {
        source: {
          transaction: async () => {
            memoryClaims++
            return null
          },
        },
      },
    } as unknown as PlatformService
    const app = Fastify()
    registerExecution(app, {
      bills,
      platform,
      taskWorker: embedded,
      chatProvider: new UnconfiguredProvider(),
      health: async () => ({ mysql: 'up', redis: 'disabled' }),
      close: async () => {
        closed = true
      },
    })
    try {
      await app.ready()
      await new Promise<void>((resolve) => setImmediate(resolve))
      assert.equal(taskClaims, embedded ? 1 : 0)
      assert.equal(memoryClaims, embedded ? 1 : 0)
    } finally {
      await app.close()
    }
    assert.equal(closed, true)
  })
}
