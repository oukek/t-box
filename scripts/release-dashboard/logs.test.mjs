import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createLogReader, logTarget, logText } from './logs.mjs'

const job = { id: 42, status: 'completed', steps: [{ name: 'Build', number: 7, status: 'completed' }] }
const context = { graph: [{ id: 'build-api', step: { key: 'api' } }], batch: { repo: 'owner/repo', runs: { api: { id: 10, attempt: 1, jobs: [job] } } } }
const input = { nodeId: 'build-api', jobId: 42, stepIndex: 0 }

test('only jobs and steps in the current release can be requested', () => {
  assert.equal(logTarget(context, input).step.number, 7)
  assert.throws(() => logTarget(context, { ...input, jobId: 999 }))
  assert.throws(() => logTarget(context, { ...input, stepIndex: 7 }))
  assert.throws(() => logTarget(context, { ...input, nodeId: 'unknown' }))
  assert.throws(() => logTarget({ ...context, batch: null }, input))
})

test('uses actual step number, caches results, and keeps job and step logs separate', async () => {
  const calls = []
  const read = createLogReader(async (args) => {
    calls.push(args)
    return 'build output'
  })
  const target = logTarget(context, input)
  assert.equal((await read(target)).text, 'build output')
  await read(target)
  assert.equal(calls.length, 1)
  assert.ok(calls[0].includes('repos/owner/repo/actions/jobs/42/steps/7/logs'))
  await read(logTarget(context, { ...input, stepIndex: undefined }))
  assert.ok(calls[1].includes('repos/owner/repo/actions/jobs/42/logs'))
})

test('old progress records resolve gaps in step numbering through job metadata', async () => {
  const calls = []
  const read = createLogReader(async (args) => {
    calls.push(args)
    return calls.length === 1 ? JSON.stringify({ run_id: 10, steps: [{ name: 'Build', number: 9 }] }) : 'old build'
  })
  const target = logTarget(context, input)
  target.step = { name: 'Build' }
  assert.equal((await read(target)).state, 'ready')
  assert.ok(calls[1].includes('repos/owner/repo/actions/jobs/42/steps/9/logs'))
})

test('unavailable running logs retry and error diagnostics are never exposed', async () => {
  let time = 0
  let count = 0
  const read = createLogReader(async () => {
    if (++count === 1) {
      throw new Error('HTTP 404 private signed URL')
    }
    return 'available'
  }, () => time)
  const target = { ...logTarget(context, input), job: { ...job, status: 'in_progress' } }
  const waiting = await read(target)
  assert.equal(waiting.state, 'waiting')
  assert.ok(!JSON.stringify(waiting).includes('private'))
  await read(target)
  assert.equal(count, 1)
  time = 10001
  assert.equal((await read(target)).text, 'available')
  const denied = createLogReader(async () => {
    throw new Error('HTTP 403 token secret')
  })
  assert.equal((await denied(target)).state, 'error')
  assert.ok(!JSON.stringify(await denied(target)).includes('secret'))
})

test('bounded plain text preserves markup as text and strips terminal controls', () => {
  assert.deepEqual(logText('\u001B[31m<script>text</script>\u001B[0m'), { text: '<script>text</script>', truncated: false })
  assert.deepEqual(logText('123456789', 5), { text: '56789', truncated: true })
})

test('simultaneous requests share one download', async () => {
  let finish
  let calls = 0
  const read = createLogReader(() => {
    calls++
    return new Promise((resolve) => {
      finish = resolve
    })
  })
  const target = logTarget(context, input)
  const first = read(target)
  const second = read(target)
  finish('log')
  assert.equal((await first).text, (await second).text)
  assert.equal(calls, 1)
})
