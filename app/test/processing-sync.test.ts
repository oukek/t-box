import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'
import { createServer } from 'vite'

test('server jobs survive a client restart without resubmission or device input, and never sync on iOS', async () => {
  const dom = new JSDOM('', { url: 'http://localhost/' })
  const keys = ['window', 'document', 'location', 'history', 'localStorage', 'sessionStorage', 'navigator', 'fetch'] as const
  const before = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  for (const key of keys.filter((key) => key !== 'fetch')) {
    Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] })
  }
  const calls: string[] = []
  let inspectPending = () => {}
  let done = false
  let id = ''
  Object.defineProperty(globalThis, 'fetch', { configurable: true, value: async (_url: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body))
    calls.push(body.action)
    if (body.action === 'submit') {
      id = body.id
    } else {
      assert.equal(body.input, undefined)
    }
    if (body.action === 'get') {
      inspectPending()
    }
    const job = { id, name: 'optimize', status: done ? 'completed' : 'running', progress: done ? 100 : 45 }
    const data = body.action === 'list' ? [job] : body.action === 'get' ? { ...job, result: { title: 'Product' } } : job
    return new Response(JSON.stringify({ data }))
  } })
  const server = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), server: { middlewareMode: true, hmr: false, watch: null }, logLevel: 'silent' })
  try {
    const { ProcessingSync } = await server.ssrLoadModule('/src/core/tasks/processing.ts')
    const { TaskQueue } = await server.ssrLoadModule('/src/core/tasks/queue.ts')
    const owner = { appId: 'demo', generation: 1, releaseId: '1', subject: 'subject', platform: 'web' }
    const providers = { optimize: { method: 'create', title: 'Optimize', resultParams: (taskId: string) => ({ taskId }) } }
    const first = new TaskQueue(async () => assert.fail('No client executor'))
    const original = new ProcessingSync(first, () => true, () => {})
    const taskId = await original.submit(owner, providers, 'optimize', 'private', 'event')
    assert.equal(first.rows[0].progress, 45)
    assert.equal(first.rows[0].recipe, undefined)
    original.reset()
    done = true
    const after = new TaskQueue(async () => assert.fail('No client executor'))
    inspectPending = () => {
      assert.equal(after.rows[0].status, 'running')
      assert.equal(after.rows[0].progress, 99)
      assert.equal(after.rows[0].stage, '正在同步结果')
    }
    const restored = new ProcessingSync(after, () => true, () => assert.fail('No duplicate completion alert'))
    await restored.refresh(owner, providers)
    await restored.refresh(owner, providers)
    assert.equal(after.rows[0].id, taskId)
    assert.equal(after.rows[0].status, 'completed')
    assert.equal(after.rows[0].progress, 100)
    assert.deepEqual(after.rows[0].result, { title: 'Product' })
    await assert.rejects(restored.refresh({ ...owner, platform: 'ios' }, providers))
    assert.deepEqual(calls, ['submit', 'list', 'get', 'list'])
  } finally {
    await server.close()
    dom.window.close()
    for (const key of keys) {
      const descriptor = before.get(key)
      if (descriptor) {
        Object.defineProperty(globalThis, key, descriptor)
      } else {
        Reflect.deleteProperty(globalThis, key)
      }
    }
  }
})
