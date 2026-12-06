import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createJobReader, retryRead } from './local-release-github-read.mjs'
import { workflowReceipt } from './local-release-github.mjs'

test('read failures retry five times with increasing waits; permission failures stop immediately', async () => {
  const waits = []
  let calls = 0
  await assert.rejects(retryRead(async () => {
    calls++
    throw new Error('HTTP 502')
  }, { sleep: async (n) => waits.push(n) }))
  assert.equal(calls, 6)
  assert.deepEqual(waits, [2000, 4000, 8000, 16000, 32000])
  await assert.rejects(retryRead(async () => {
    throw new Error('HTTP 403')
  }, { sleep: async () => assert.fail('must not retry') }))
})
test('empty CLI steps hydrate from the same run job and cache completed details', async () => {
  let calls = 0
  const read = createJobReader(async () => {
    calls++
    return JSON.stringify({ id: 42, run_id: 7, steps: [{ name: 'build', number: 8, status: 'completed', started_at: 'start' }] })
  })
  const run = () => ({ id: 7, jobs: [{ id: 42, status: 'completed', steps: [] }] })
  const first = run()
  await read('owner/repo', first)
  await read('owner/repo', run())
  assert.equal(calls, 1)
  assert.equal(first.jobs[0].steps[0].number, 8)
  const wrong = run()
  wrong.id = 99
  await assert.rejects(read('owner/repo', wrong), /不属于/)
})
test('receipt recovery reads job logs when step summaries are empty and retries delayed logs without dispatching', async () => {
  let calls = 0
  const id = '00000000-0000-4000-8000-000000000001'
  const receipt = await workflowReceipt('owner/repo', { id: 7, jobs: [{ id: 42, steps: [] }] }, { kind: 'ui' }, async (args) => {
    assert.deepEqual(args, ['api', 'repos/owner/repo/actions/jobs/42/logs'])
    return ++calls === 1 ? '' : 'Reserved system build: ' + id
  }, { sleep: async () => {}, notify: () => {} })
  assert.equal(receipt, id)
  assert.equal(calls, 2)
})
