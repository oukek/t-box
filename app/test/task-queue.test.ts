import type { TaskRunner } from '../src/core/tasks/queue'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { sameOwner, snapshot, TaskQueue } from '../src/core/tasks/queue'

const owner = { appId: 'sample', subject: 'viewer', generation: 1, releaseId: 'sample-1', platform: 'web' as const }
const spec: TaskRunner = { owner, title: '文件', kind: 'download', run: async () => ({ result: 'private' }) }

test('queue limits concurrency, cancellation wins over late progress and late results', async () => {
  const queue = new TaskQueue(async () => {})
  let finish!: () => void
  const gate = new Promise<void>((resolve) => {
    finish = resolve
  })
  let started = 0
  for (let i = 0; i < 5; i++) {
    queue.add({ ...spec, async run(_signal, report) {
      started++
      report('started', 10)
      await gate
      report('late', 90)
      return { result: 'private' }
    } })
  }
  await setImmediate()
  assert.equal(started, 3)
  const running = queue.rows[4]!
  assert.equal(running.progress, 10)
  queue.cancel(running)
  queue.cancel(queue.rows[0]!)
  queue.remove(queue.rows[3]!)
  finish()
  await setImmediate()
  assert.equal(started, 4)
  assert.equal(running.status, 'cancelled')
  assert.equal(running.progress, 10)
  assert.equal(running.result, undefined)
  assert.equal(queue.rows.filter((row) => row.status === 'completed').length, 2)
})

test('retry rechecks authorization, returns only scoped results and clears retained data', async () => {
  let authorized = true
  let attempts = 0
  const queue = new TaskQueue(async () => {
    if (!authorized) {
      throw new Error('revoked')
    }
  })
  queue.add({ ...spec, async run() {
    if (!attempts++) {
      throw new Error('network')
    }
    return { result: 'private' }
  } })
  await setImmediate()
  const row = queue.rows[0]!
  assert.equal(row.status, 'failed')
  authorized = false
  queue.retry(row)
  await setImmediate()
  assert.equal(row.error, 'revoked')
  assert.equal(attempts, 1)
  authorized = true
  queue.retry(row)
  queue.retry(row)
  await setImmediate()
  assert.equal(row.status, 'completed')
  assert.equal(attempts, 2)
  assert.equal(snapshot(row).result, undefined)
  assert.equal(snapshot(row, true).result, 'private')
  for (const change of [{ subject: 'other' }, { appId: 'other' }, { generation: 2 }, { releaseId: 'new' }]) {
    assert.equal(sameOwner(owner, { ...owner, ...change }), false)
  }
  queue.remove(row)
  assert.equal(queue.rows.length, 0)
  assert.equal(row.result, undefined)
  assert.equal(row.run, undefined)
})

test('file cache cleanup only drops completed copies, keeping results and resumable downloads', async () => {
  const queue = new TaskQueue(async () => {})
  const original = new File(['user document'], 'document.txt')
  const result = { id: 'saved-resource' }
  queue.add({ ...spec, run: async () => ({ result, file: original }) })
  await setImmediate()
  const completed = queue.rows[0]!
  const recipe = { kind: 'download' as const, fileId: 'pending', prefix: 'YWJj' }
  queue.add({ ...spec, recipe })
  queue.clearFileCache()
  assert.equal(completed.file, undefined)
  assert.equal(completed.result, result)
  assert.equal(completed.status, 'completed')
  assert.equal(queue.rows[0]?.recipe, recipe)
  assert.equal(recipe.prefix, 'YWJj')
  assert.equal(await original.text(), 'user document')
})

test('only the host with the shared claim executes, duplicate devices cannot retry the operation', async () => {
  let winner: string | undefined
  let runs = 0
  const queues = ['web', 'mac', 'iphone', 'ipad'].map((device) => {
    const queue = new TaskQueue(async (_, __, recipe) => {
      winner ??= recipe?.claim?.owner
      return winner === recipe?.claim?.owner
    })
    queue.add({ ...spec, recipe: { kind: 'download', fileId: 'file', claim: { operationId: 'invoice:123', owner: device } }, async run() {
      runs++
      return { result: 'only once' }
    } })
    return queue
  })
  await setImmediate()
  queues.forEach((queue) => queue.retry(queue.rows[0]!))
  await setImmediate()
  assert.equal(runs, 1)
  assert.deepEqual(queues.map((queue) => queue.rows[0]!.status), ['completed', 'cancelled', 'cancelled', 'cancelled'])
})

test('the losing tab relinquishes a restored task without modifying the shared record', async () => {
  const queue = new TaskQueue(async () => assert.fail(), () => assert.fail(), async () => false)
  queue.restore({ ...spec, id: 'same', status: 'queued', stage: '', created: 1, controller: new AbortController() })
  await setImmediate()
  assert.equal(queue.rows.length, 0)
})

test('standby transfers release concurrency slots and completed peers never run locally', async () => {
  let count = 0
  const queue = new TaskQueue(async () => ++count <= 3 ? { waiting: 37 } : { result: { id: 'shared' } })
  let executions = 0
  for (let i = 0; i < 4; i++) {
    queue.add({ ...spec, run: async () => {
      executions++
      return { result: null }
    } })
  }
  await setImmediate()
  assert.equal(executions, 0)
  assert.equal(queue.rows[0]!.status, 'completed')
  assert.deepEqual(queue.rows[0]!.result, { id: 'shared' })
  for (const row of queue.rows.slice(1)) {
    assert.equal(row.progress, 37)
    assert.equal(row.standby, true)
    queue.cancel(row)
  }
})
