import assert from 'node:assert/strict'
import test from 'node:test'
import { waitForWorkflow } from './local-release-github.mjs'

const sha = 'a'.repeat(40)
const step = { kind: 'ios', upload: false, label: 'iOS 1.0.0 (8) · 打包 IPA', workflow: 'ios-release.yml', inputs: { upload: 'false', build_number: '8' } }
const finished = { headSha: sha, headBranch: 'main', event: 'workflow_dispatch', status: 'completed', conclusion: 'success', attempt: 1 }
function fixture() {
  const calls = []
  const record = { dispatched: true, id: 100, status: 'completed', conclusion: 'failure', title: step.label, jobs: [{ id: 10 }], attempt: 2 }
  const options = {
    sha,
    repo: 'owner/ark',
    branch: 'main',
    step,
    record,
    save() {},
    sleep: async () => {},
    confirm: async () => calls.push('confirm'),
    gh: async ([cmd, sub, id]) => {
      if (cmd === 'api' && sub.endsWith('/dispatches')) {
        calls.push('post')
        assert.equal(record.id, undefined)
        assert.equal(record.jobs, undefined)
        assert.equal(record.attempt, undefined)
        return '{"workflow_run_id":200}'
      }
      if (cmd === 'api') {
        return sha
      }
      if (sub === 'list') {
        calls.push('list')
        return '[]'
      }
      if (sub === 'view' && id === '100') {
        throw new Error('failed to get run: HTTP 404: Not Found (https://api.github.com/repos/owner/ark/actions/runs/100?exclude_pull_requests=true)')
      }
      assert.deepEqual([cmd, sub, id], ['run', 'view', '200'])
      return JSON.stringify({ ...finished, databaseId: 200 })
    },
  }
  return { calls, record, options }
}

test('deleted build-only iOS run: resume diagnoses, explicit retry dispatches once and saves new id', async () => {
  const { calls, record, options } = fixture()
  await assert.rejects(waitForWorkflow(options), /已删除/)
  assert.equal(record.id, 100)
  assert.equal(record.missing, true)
  await waitForWorkflow({ ...options, retry: true })
  await waitForWorkflow(options)
  assert.deepEqual(calls, ['list', 'list', 'confirm', 'post'])
  assert.deepEqual(record.previousIds, [100])
  assert.equal(record.id, 200)
  assert.equal(record.missing, undefined)
})
test('deleted uploads, unreadable repository, transient failures and moved branch cannot trigger a second deployment', async () => {
  for (const mode of ['upload', 'forbidden', 'offline', 'moved', 'ambiguous', 'decline']) {
    const { options, calls } = fixture()
    const gh = async (args) => {
      if (mode === 'forbidden' && args[1] === 'list') {
        throw new Error('HTTP 403')
      }
      if (mode === 'offline') {
        throw new Error('timeout')
      }
      if (mode === 'moved' && args[1].includes('/commits/')) {
        return 'b'.repeat(40)
      }
      if (mode === 'ambiguous' && args[1] === 'list') {
        return JSON.stringify([100, 101].map((databaseId) => ({ databaseId, headSha: sha, displayTitle: step.label })))
      }
      return options.gh(args)
    }
    await assert.rejects(waitForWorkflow({ ...options, gh, retry: true, step: { ...step, upload: mode === 'upload' }, confirm: async () => {
      if (mode === 'decline') {
        throw new Error('cancel')
      }
    } }))
    assert.ok(!calls.includes('post'), mode)
  }
})
test('lost dispatch reply recovers one matching run, including legacy title tracking', async () => {
  for (const legacy of [true, false]) {
    const { options, calls } = fixture()
    const record = legacy ? { key: sha + '-legacy-ios', dispatched: true } : {}
    const gh = async (args) => {
      if (args[1].endsWith('/dispatches')) {
        calls.push('post')
        throw new Error('timeout')
      }
      const run = { ...finished, displayTitle: record.key || step.label, databaseId: 200 }
      if (args[1] === 'list') {
        return JSON.stringify([run])
      }
      return args[1] === 'view' ? JSON.stringify(run) : options.gh(args)
    }
    if (!legacy) {
      await assert.rejects(waitForWorkflow({ ...options, record, gh }), /响应中断/)
    }
    await waitForWorkflow({ ...options, record, gh, retry: true })
    assert.equal(record.id, 200)
    assert.deepEqual(calls, legacy ? [] : ['post', 'confirm'])
  }
})
test('existing timed-out or failed package retries the same run once, even if the first poll is stale', async () => {
  for (const conclusion of ['failure', 'timed_out', 'cancelled']) {
    const { options } = fixture()
    let attempts = 0
    let reruns = 0
    await waitForWorkflow({ ...options, retry: true, gh: async (args) => {
      if (args[1] === 'rerun') {
        assert.equal(args[2], '100')
        assert.equal(args.includes('--failed'), conclusion === 'failure')
        reruns++
        return ''
      }
      assert.equal(args[1], 'view')
      return JSON.stringify(++attempts <= 2 ? { ...finished, conclusion } : { ...finished, attempt: 2 })
    } })
    assert.equal(reruns, 1)
  }
})

test('stale rerun status has a bounded wait and resuming does not request another rerun', async () => {
  const { options, record } = fixture()
  let reruns = 0
  let stale = true
  const gh = async (args) => {
    if (args[1] === 'rerun') {
      reruns++
      return ''
    }
    assert.equal(args[1], 'view')
    return JSON.stringify(stale ? { ...finished, conclusion: 'timed_out' } : { ...finished, attempt: 2 })
  }
  for (let i = 0; i < 2; i++) {
    await assert.rejects(waitForWorkflow({ ...options, retry: true, gh }), /尚未更新重跑状态/)
    assert.equal(record.status, 'queued')
  }
  stale = false
  await waitForWorkflow({ ...options, gh })
  assert.equal(record.retriedAttempt, undefined)
  assert.equal(reruns, 1)
})
