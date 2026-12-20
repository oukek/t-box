import assert from 'node:assert/strict'
import test from 'node:test'
import { readReceipt, waitForWorkflow, workflowReceipt } from './local-release-github.mjs'
import { executeGraph, nodeDone, releaseGraph } from './local-release-graph.mjs'
import { assertNewIosBuild, iosBuildHistory, iosReleaseStep } from './local-release-ios.mjs'
import { loadPlan, planKey, skipPendingIos } from './local-release-plan.mjs'

const ios = { version: '1.0.0', buildNumber: 2, upload: true }
const step = iosReleaseStep(ios, '1.0.0')

test('skip only an undispatched iOS build and resume already approved candidates without another build', async () => {
  const plan = { branch: 'main', ui: '1.8.0', macosCore: '1.5.0', deployApi: true, applications: { todo: '1.4.0' }, notes: '本批更新' }
  const targets = [{ id: 'todo', receipt: 'app-receipt' }]
  const steps = [{ key: 'api', kind: 'api' }, { key: 'ui', kind: 'ui' }, { key: 'todo', kind: 'app', id: 'todo', inputs: { application: '待办事项 (todo)' } }]
  const runs = Object.fromEntries(steps.map((s) => [s.key, { done: true }]))
  const state = {
    approved: true,
    pushed: true,
    planKey: planKey({ ...plan, ios }),
    runs,
    targets,
    ui: { receipt: 'ui-receipt' },
    ios,
    iosBuilds: { '1.0.0': 1 },
  }
  const remaining = skipPendingIos(state, plan, steps)
  assert.equal(remaining.planKey, planKey(plan))
  assert.equal(remaining.skippedIos.previousPlanKey, state.planKey)
  assert.equal(remaining.skippedIos.buildNumber, ios.buildNumber)
  assert.equal(remaining.ios, undefined)
  assert.equal(state.ios, ios)
  assert.deepEqual(iosBuildHistory(remaining), state.iosBuilds)
  const graph = releaseGraph({ plan, steps, targets })
  const executed = []
  await executeGraph(graph, graph.filter((n) => nodeDone(n, remaining)).map((n) => n.id), async (n) => executed.push(n.id), () => {})
  assert.deepEqual(executed, ['publish-ui', 'publish-todo'])
  for (const extra of [
    { approved: false },
    { pushed: false },
    { complete: true },
    { runs: {} },
    { runs: { ...runs, ios: { dispatched: true } } },
    { progress: { 'build-ios': { status: 'running' } } },
  ]) {
    assert.throws(() => skipPendingIos({ ...state, ...extra }, plan, steps))
  }
  for (const extra of [{ ios }, { notes: '另一个版本' }, { macosCore: '1.6.0' }, { applications: {} }, { deployApi: false }, { branch: 'dev' }]) {
    assert.throws(() => skipPendingIos(state, { ...plan, ...extra }, steps))
  }
  assert.throws(() => skipPendingIos(state, plan, []))
  assert.throws(() => skipPendingIos(state, plan, [...steps, step]))
})

test('iOS plan validates explicit version, build number and upload intent', async () => {
  assert.equal(iosReleaseStep(undefined, '1.0.0'), null)
  assert.equal(step.workflow, 'ios-release.yml')
  assert.deepEqual(step.inputs, { build_number: '2', upload: 'true' })
  for (const invalid of [null, {}, { ...ios, version: '1.0.1' }, { ...ios, buildNumber: 0 }, { ...ios, buildNumber: 1.5 }, { ...ios, buildNumber: '2' }, { ...ios, buildNumber: Infinity }, { ...ios, upload: 'true' }, { ...ios, upload: undefined }]) {
    assert.throws(() => iosReleaseStep(invalid, '1.0.0'), /ios 需要/)
  }
  const base = { branch: 'main', ui: null, deployApi: false, notes: 'iOS', applications: {} }
  const key = planKey({ ...base, ios })
  for (const variant of [undefined, { ...ios, buildNumber: 3 }, { ...ios, upload: false }]) {
    assert.notEqual(key, planKey({ ...base, ios: variant }))
  }
  const loaded = await loadPlan()
  if (loaded.plan.ios) {
    assert.deepEqual(loaded.steps.find((s) => s.kind === 'ios'), iosReleaseStep(loaded.plan.ios, loaded.plan.ios.version))
  }
})

test('iOS waits for publication and resumes an upload failure without republishing apps', async () => {
  const targets = [{ id: 'todo' }, { id: 'shop-tools' }]
  const steps = [...targets.map((t) => ({ key: t.id, id: t.id, kind: 'app', inputs: { application: t.id } })), { key: 'api', kind: 'api' }, step]
  const graph = releaseGraph({ plan: { appsAfterApi: ['todo'], ios }, steps, targets })
  assert.deepEqual(graph.find((n) => n.id === 'build-ios').deps, ['publish-todo', 'publish-shop-tools'])
  assert.ok(!graph.find((n) => n.id === 'approve').deps.includes('build-ios'))
  const completed = new Set()
  await assert.rejects(executeGraph(graph, [], async (node) => {
    assert.ok(node.deps.every((id) => completed.has(id)))
    if (node.id === 'build-ios') {
      throw new Error('upload response lost')
    }
    completed.add(node.id)
  }, () => {}), /upload response lost/)
  assert.ok(completed.has('publish-todo') && completed.has('publish-shop-tools'))
  const resumed = []
  await executeGraph(graph, completed, async (node) => resumed.push(node.id), () => {})
  assert.deepEqual(resumed, ['build-ios'])
  const node = graph.find((n) => n.id === 'build-ios')
  assert.equal(nodeDone(node, { runs: { ios: { done: true } } }), true)
  assert.equal(nodeDone(node, { runs: { ios: { status: 'completed' } } }), false)
})

test('iOS-only graph still waits for preparation and confirmation', async () => {
  const graph = releaseGraph({ plan: { ios }, steps: [step], targets: [] })
  const order = []
  await executeGraph(graph, [], async (n) => order.push(n.id), () => {})
  assert.deepEqual(order, ['prepare', 'approve', 'build-ios'])
})

test('used build numbers survive later batches and uncertain upload outcomes', () => {
  const state = { ios, runs: { ios: { dispatched: true, done: false } }, iosBuilds: { '0.9.0': 9 } }
  assert.throws(() => assertNewIosBuild(ios, state), /已派发/)
  assert.throws(() => assertNewIosBuild({ ...ios, buildNumber: 1 }, state), /已派发/)
  const history = iosBuildHistory(state)
  assert.deepEqual(history, { '0.9.0': 9, '1.0.0': 2 })
  assert.throws(() => assertNewIosBuild(ios, { iosBuilds: history }), /已派发/)
  assert.doesNotThrow(() => assertNewIosBuild({ ...ios, buildNumber: 3 }, state))
  assert.doesNotThrow(() => assertNewIosBuild(ios, { ios, runs: {} }))
})

test('iOS receipt requires the planned version, build and upload outcome', async () => {
  const log = 'job\tstep\t2026-12-03T00:00:00Z iOS release ready: 1.0.0 (2), uploaded true.'
  const expected = { version: '1.0.0', buildNumber: 2, uploaded: true }
  assert.deepEqual(readReceipt(log, step), expected)
  for (const invalid of ['', log.replace('1.0.0', '1.0.1'), log.replace('(2)', '(1)'), log.replace('true', 'false'), log + '\n' + log.replace('(2)', '(3)')]) {
    assert.throws(() => readReceipt(invalid, step), /回执/)
  }
  assert.deepEqual(readReceipt(log.replace('true', 'false'), { ...step, upload: false }), { ...expected, uploaded: false })
  const receipt = await workflowReceipt('owner/repo', { id: 1, jobs: [{ id: 42, steps: [{ name: '输出 iOS 发布回执', conclusion: 'success' }] }] }, step, async (args) => {
    assert.deepEqual(args, ['api', 'repos/owner/repo/actions/jobs/42/logs'])
    return log
  })
  assert.deepEqual(receipt, expected)
})

test('iOS workflow dispatch is correlated and resume never dispatches twice', async () => {
  const sha = 'a'.repeat(40)
  const record = {}
  const calls = []
  const gh = async (args) => {
    calls.push(args)
    if (args[0] === 'api' && args[1].endsWith('/dispatches')) {
      assert.ok(args.includes('inputs[build_number]=2') && args.includes('inputs[upload]=true'))
      assert.ok(args.includes('inputs[expected_sha]=' + sha))
      return JSON.stringify({ workflow_run_id: 100 })
    }
    if (args[0] === 'api') {
      return sha
    }
    const run = { databaseId: 100, headSha: sha, displayTitle: record.key, status: 'completed', conclusion: 'success', attempt: 1 }
    return JSON.stringify(args[1] === 'list' ? [run] : run)
  }
  const options = { step, record, sha, repo: 'owner/repo', branch: 'main', save() {}, gh, sleep: async () => {} }
  await waitForWorkflow(options)
  await waitForWorkflow(options)
  assert.equal(calls.filter((args) => args[1].endsWith('/dispatches')).length, 1)
})

test('failed iOS upload cannot be automatically rerun with the same build number', async () => {
  const sha = 'a'.repeat(40)
  const record = { key: 'ios-run', dispatched: true, id: 100 }
  const calls = []
  await assert.rejects(waitForWorkflow({ step, record, sha, repo: 'owner/repo', branch: 'main', retry: true, save() {}, gh: async (args) => {
    calls.push(args)
    return JSON.stringify({ headSha: sha, displayTitle: record.key, status: 'completed', conclusion: 'failure', attempt: 1 })
  } }), /递增 ios.buildNumber/)
  assert.ok(!calls.some((args) => args.includes('rerun') || args.includes('workflow')))
})
