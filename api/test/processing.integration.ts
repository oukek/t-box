import type { ApplicationBackend } from '@t-box/app-server-sdk'
import type { ApplicationPlatform } from '../src/application-platform/service.js'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { ApplicationProcessing } from '../src/application-platform/processing.js'
import { createDataSource } from '../src/db/data-source.js'
import { assertDisposableDatabase } from './fixtures.js'

const source = createDataSource()
assertDisposableDatabase(String(source.options.database))
await source.initialize()
const user = randomUUID()
const app = 'demo'
let active = true
const platform = {
  async assertActive() {
    assert.ok(active)
    return { installation: { grants: ['demo.create'] }, release: { platforms: ['web'], backend: { binding: app } } }
  },
  subject: () => user,
} as unknown as ApplicationPlatform
let calls = 0
let resume!: () => void
const gate = new Promise<void>((resolve) => {
  resume = resolve
})
const backend: ApplicationBackend = {
  lifecycle: async () => {
    throw new Error('unexpected lifecycle')
  },
  operation: async () => null,
  invoke: async () => null,
  processing: { optimize: { method: 'create', async execute(r, signal, report) {
    calls++
    await report(45)
    await gate
    signal.throwIfAborted()
    return { result: r.arguments }
  } } },
}
const workers = [0, 1].map(() => new ApplicationProcessing(source, platform, new Map([[app, backend]])))
const submit = { releaseId: 'demo1', generation: 1, platform: 'web', action: 'submit', input: 'sample', name: 'optimize', operationId: 'event1' }
async function run(action: string, id: string, worker = 0, fields: object = {}) {
  const result = await workers[worker]!.request(user, app, { ...submit, action, id, ...fields })
  assert.ok(!Array.isArray(result))
  return result
}
try {
  const [first, second] = await Promise.all([run('submit', randomUUID()), run('submit', randomUUID(), 1)])
  assert.equal(first.id, second.id)
  const id = first.id
  for (let n = 0; n < 60 && (await run('get', id)).progress !== 45; n++) {
    await delay(30)
  }
  assert.equal((await run('get', id, 1)).progress, 45)
  assert.equal(calls, 1)
  await assert.rejects(run('submit', randomUUID(), 0, { input: 'changed' }))
  await assert.rejects(run('get', id, 1, { platform: 'ios' }))
  await assert.rejects(workers[0]!.request(randomUUID(), app, { ...submit, id, action: 'get' }))
  active = false
  await assert.rejects(run('get', id))
  active = true
  const other = await run('submit', randomUUID(), 0, { operationId: 'event2' })
  assert.equal((await run('cancel', other.id, 1)).status, 'cancelled')
  const lost = await run('submit', randomUUID(), 0, { operationId: 'lost' })
  for (let n = 0; n < 60 && (await run('get', lost.id)).progress !== 45; n++) {
    await delay(30)
  }
  assert.equal((await run('get', lost.id)).progress, 45)
  await source.createQueryBuilder().update('application_processing_leases').set({ lease_until: () => 'UTC_TIMESTAMP(3)' }).where({ task_id: lost.id }).execute()
  await workers[1]!.sweep()
  assert.equal((await run('get', id)).status, 'running')
  assert.equal((await run('get', lost.id)).status, 'interrupted')
  const before = calls
  assert.equal((await run('submit', randomUUID(), 1, { operationId: 'lost' })).id, lost.id)
  assert.equal(calls, before)
  resume()
  for (let n = 0; n < 60 && (await run('get', id)).status === 'running'; n++) {
    await delay(30)
  }
  const done = await run('get', id, 1)
  assert.equal(done.status, 'completed')
  const summaries = await workers[1]!.request(user, app, { ...submit, action: 'list' })
  assert.ok(Array.isArray(summaries))
  assert.equal(summaries.find((item) => item.id === id)?.status, 'completed')
  assert.ok(summaries.every((item) => !('result' in item)))
  assert.deepEqual(done.result, { result: 'sample' })
  assert.equal((await run('get', other.id)).status, 'cancelled')
  assert.equal((await run('get', lost.id)).status, 'interrupted')
  const count = calls
  assert.equal((await run('submit', randomUUID(), 1)).id, id)
  assert.equal(calls, count)
  await source.createQueryBuilder().update('application_processing').set({ created_at: () => 'DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 31 MINUTE)' }).where({ id }).execute()
  await workers[0]!.sweep()
  await assert.rejects(run('get', id))
  await assert.rejects(run('submit', randomUUID()))
  console.log('Processing passed: single execution, progress, reconnect, isolation, cancellation, expiry')
} finally {
  resume()
  await source.createQueryBuilder().delete().from('application_processing_leases').where('task_id IN (SELECT id FROM application_processing WHERE user_id = :user)', { user }).execute()
  for (const table of ['application_processing', 'application_task_claims']) {
    await source.createQueryBuilder().delete().from(table).where({ user_id: user }).execute()
  }
  await source.destroy()
}
