import type { Recipe, SavedTask } from '../src/core/tasks/journal'
import type { TaskRunner } from '../src/core/tasks/queue'
import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { downloadRunner } from '../src/core/tasks/download'
import { recordTask, recoverRow } from '../src/core/tasks/journal'
import { TaskQueue } from '../src/core/tasks/queue'

const owner = { appId: 'sample', subject: 'a', generation: 2, releaseId: 'v2', platform: 'web' as const }
const file = { id: 'f', size: 5, mimeType: 'text/plain', name: 'a', source: 'uploaded' as const, createdAt: 'now' }
function saved(recipe: Recipe): SavedTask {
  return { id: 'task', account: 'a', recipe, owner, kind: recipe.kind, status: 'running', title: 'sample', created: 123, stage: '' }
}

test('download checkpoints resume at an exact byte offset and survive a queue restart', async () => {
  const recipe: Recipe = { kind: 'download', fileId: file.id }
  let checkpoint!: SavedTask
  const run = downloadRunner(recipe, async (offset) => {
    if (offset) {
      throw new Error('disconnected')
    }
    return { file, offset, base64: btoa('abc') }
  }, () => {
    checkpoint = structuredClone(saved(recipe))
  })
  await assert.rejects(run(new AbortController().signal, () => {}), /disconnected/)
  assert.equal(checkpoint.recipe.kind, 'download')
  const progress: number[] = []
  const resume = downloadRunner(checkpoint.recipe, async (offset) => {
    assert.equal(offset, 3)
    return { file, offset, base64: btoa('de') }
  }, () => assert.fail())
  const result = await resume(new AbortController().signal, (_, percent) => progress.push(percent!))
  assert.equal(progress[0], 60)
  assert.equal(await result.file?.text(), 'abcde')
  assert.equal(checkpoint.recipe.prefix, undefined)
})

test('legacy server full response replaces prefix and mismatched offsets fail closed', async () => {
  const recipe: Recipe = { kind: 'download', fileId: file.id, prefix: btoa('abc') }
  const signal = new AbortController().signal
  const bad = downloadRunner(recipe, async () => ({ file, offset: 0, base64: btoa('de') }), () => {})
  await assert.rejects(bad(signal, () => {}), /位置/)
  const legacy = downloadRunner(recipe, async () => ({ file, base64: btoa('hello') }), () => {})
  assert.equal(await (await legacy(signal, () => {})).file?.text(), 'hello')
})

test('only pending downloads restart, once, after fresh authorization', async () => {
  let starts = 0
  let checks = 0
  const queue = new TaskQueue(async () => {
    checks++
    throw new Error('revoked')
  })
  const record = saved({ kind: 'download', fileId: 'f' })
  const runner: TaskRunner = { owner, kind: 'download', title: 'title', async run() {
    starts++
    return { result: file }
  } }
  queue.restore(recoverRow(record, runner))
  queue.restore(recoverRow(record, runner))
  await setImmediate()
  assert.equal(checks, 1)
  assert.equal(starts, 0)
  assert.equal(queue.rows[0]?.status, 'failed')
  for (const status of ['failed', 'completed', 'cancelled'] as const) {
    assert.equal(recoverRow({ ...record, status }, runner).status, status)
  }
  const upload = recoverRow(saved({ kind: 'upload', key: 'key', size: 4 }))
  assert.equal(upload.status, 'failed')
  assert.equal(upload.run, undefined)
  assert.match(upload.stage, /重新选择/)
})

test('AI processing requires opt-in and manual retry, with no retained input after completion', async () => {
  const recipe: Recipe = { kind: 'processing', key: 'original', name: 'example', input: 'private', persistent: true }
  const queue = new TaskQueue(async () => {})
  let starts = 0
  const row = recoverRow(saved(recipe), { owner, kind: 'processing', title: 'AI', async run() {
    starts++
    return { result: 'success' }
  } })
  queue.restore(row)
  await setImmediate()
  assert.equal(starts, 0)
  assert.equal(recordTask('a', { ...row, recipe: { ...recipe, persistent: false } }), undefined)
  queue.retry(queue.rows[0]!)
  await setImmediate()
  const record = recordTask('a', queue.rows[0]!)!
  assert.equal(starts, 1)
  assert.equal(record.result, 'success')
  assert.equal('input' in record.recipe, false)
  assert.equal('run' in record, false)
  assert.equal('controller' in record, false)
})

test('pending upload source survives restart, failed upload stays manual, terminal rows forget bytes', async () => {
  const record = saved({ kind: 'upload', key: 'key', size: 4, bytes: new ArrayBuffer(4), digest: 'hash' })
  let starts = 0
  const runner: TaskRunner = { owner, kind: 'upload', title: 'sample', async run() {
    starts++
    return { result: file }
  } }
  const row = recoverRow(record, runner)
  assert.equal(row.status, 'queued')
  const failed = recoverRow({ ...record, status: 'failed' }, runner)
  assert.equal(failed.status, 'failed')
  assert.equal(failed.run, runner.run)
  const queue = new TaskQueue(async () => {})
  queue.restore(row)
  await setImmediate()
  assert.equal(starts, 1)
  assert.equal(queue.rows[0]?.status, 'completed')
  for (const status of ['completed', 'cancelled'] as const) {
    assert.equal('bytes' in recordTask('a', { ...row, status })!.recipe, false)
  }
  assert.equal(recoverRow(saved({ kind: 'upload', key: 'key', size: 4, mode: 'legacy' })).run, undefined)
})

test('cancel during durable preparation prevents authorization and transfer', async () => {
  const queue = new TaskQueue(async () => assert.fail('unexpected authorization'))
  const recipe: Recipe = { kind: 'upload', key: 'key', size: 1, bytes: new ArrayBuffer(1) }
  let released!: () => void
  const pending = new Promise<void>((resolve) => {
    released = resolve
  })
  queue.add({ owner, recipe, kind: 'upload', title: 'sample', prepare: () => pending, run: async () => assert.fail() })
  queue.cancel(queue.rows[0]!)
  released()
  await setImmediate()
  assert.equal(recipe.bytes, undefined)
  assert.equal(queue.rows[0]?.status, 'cancelled')
})
