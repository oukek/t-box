import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readdir, readFile } from 'node:fs/promises'
import test from 'node:test'
import { parse } from 'yaml'

function verifyManualWorkflows(sources) {
  const desktop = 'desktop-release.yml'
  const callers = []
  for (const [name, source] of sources) {
    const workflow = parse(source)
    const triggers = Object.keys(workflow.on ?? {}).sort()
    // The web-only release invokes the same build job with a fixed UI scope.
    // Keep all entry points manual and guard both sides of the one reusable job.
    assert.deepEqual(triggers, name === desktop ? ['workflow_call', 'workflow_dispatch'] : ['workflow_dispatch'], name)
    if (name === desktop) {
      assert.deepEqual(workflow.on.workflow_call?.inputs?.components, { required: true, type: 'string' })
    }
    for (const job of Object.values(workflow.jobs)) {
      if (job.uses?.includes(`/.github/workflows/${desktop}`)) {
        callers.push({ name, uses: job.uses, components: job.with?.components })
      }
    }
  }
  assert.deepEqual(callers, [{ name: 'web-oss.yml', uses: `./.github/workflows/${desktop}`, components: 'ui' }])
}

test('every repository workflow is manual-only', async () => {
  const folder = new URL('../.github/workflows/', import.meta.url)
  const sources = new Map()
  for (const name of await readdir(folder)) {
    if (!/\.ya?ml$/.test(name)) {
      continue
    }
    sources.set(name, await readFile(new URL(name, folder), 'utf8'))
  }
  verifyManualWorkflows(sources)
})

test('workflow guard rejects automatic triggers, additional callers and broader release scopes', () => {
  const desktop = 'on: {workflow_dispatch: {}, workflow_call: {inputs: {components: {required: true, type: string}}}}\njobs: {}'
  const web = 'on: {workflow_dispatch: {}}\njobs: {candidate: {uses: ./.github/workflows/desktop-release.yml, with: {components: ui}}}'
  const verify = (webSource, desktopSource = desktop, extra = []) => verifyManualWorkflows([['web-oss.yml', webSource], ['desktop-release.yml', desktopSource], ...extra])
  verify(web)
  for (const trigger of ['push', 'pull_request', 'schedule', 'workflow_run', 'workflow_call']) {
    assert.throws(() => verify(web.replace('workflow_dispatch:', `${trigger}: {}, workflow_dispatch:`)), /web-oss\.yml/)
  }
  assert.throws(() => verify(web, desktop.replace('workflow_call:', 'push: {}, workflow_call:')), /desktop-release\.yml/)
  assert.throws(() => verify(web, desktop, [['other.yml', web]]))
  assert.throws(() => verify(web.replace('components: ui', 'components: both')))
})

test('integration runner refuses implicit or production database selection before launching suites', () => {
  for (const name of ['', 't_box', 'production', 't_box_test_', 't_box_test_a;drop']) {
    const run = spawnSync(process.execPath, ['scripts/test-integration.mjs'], { encoding: 'utf8', env: { ...process.env, MYSQL_DATABASE: name } })
    assert.notEqual(run.status, 0)
    assert.ok(run.stderr.includes('disposable database'))
    assert.equal(run.stdout.includes('Integration:'), false)
  }
})
