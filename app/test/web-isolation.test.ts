import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { WebResourceAdapter } from '../src/core/app-runtime/resources/web'
import { APPLICATION_FRAME_SANDBOX } from '../src/core/app-runtime/sandbox'

const digest = (s: string) => createHash('sha256').update(s).digest('hex')

test('统一产物来源仅共享已校验的公开文件，损坏和断网均不能降级直连', async (t) => {
  assert.ok(!APPLICATION_FRAME_SANDBOX.includes('allow-same-origin'))
  const network = new Map<string, string>()
  const stored = new Map<string, Response>()
  const browser = { onLine: true }
  let quota = true
  const globals = {
    location: { origin: 'https://host.test' },
    navigator: browser,
    caches: { open: async () => ({
      match: async (url: string) => stored.get(url)?.clone(),
      put: async (url: string, response: Response) => {
        if (!quota) {
          throw new Error('quota')
        }
        stored.set(url, response)
      },
      delete: async (url: string) => stored.delete(url),
    }) },
    fetch: async (url: URL, options: RequestInit) => {
      assert.equal(options.credentials, 'omit')
      assert.equal(options.redirect, 'error')
      assert.ok(browser.onLine)
      assert.ok(network.has(url.href))
      return new Response(network.get(url.href))
    },
  }
  for (const [name, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true })
    t.after(() => {
      if (old) {
        Object.defineProperty(globalThis, name, old)
      } else {
        Reflect.deleteProperty(globalThis, name)
      }
    })
  }
  function pkg(appId: string, path = 'assets/main.js') {
    const files = { 'index.html': digest(appId), [path]: digest('main') }
    const hash = digest(JSON.stringify(files))
    const entryUrl = `https://apps.test/${appId}/${hash}/`
    network.set(entryUrl + 'artifact.json', JSON.stringify({ protocol: 1, appId, digest: hash, files }))
    network.set(entryUrl + 'index.html', appId)
    network.set(entryUrl + path, 'main')
    return { appId, digest: hash, releaseId: appId, entryUrl }
  }
  const a = pkg('calendar')
  const b = pkg('time')
  const adapter = new WebResourceAdapter()
  await assert.rejects(adapter.prepare({ ...a, entryUrl: globals.location.origin }))
  await assert.rejects(adapter.prepare(pkg('invalid', '../main.js')))
  for (const item of [a, b]) {
    assert.equal(await adapter.prepare(item), 'ready')
  }
  network.set(a.entryUrl + 'assets/main.js', 'changed')
  await assert.rejects(adapter.prepare(a, undefined, true))
  browser.onLine = false
  for (const item of [a, b]) {
    const cold = new WebResourceAdapter()
    assert.equal(await cold.prepare(item), 'ready')
    assert.equal(await (await cold.open(item)).bundle?.get('index.html')?.text(), item.appId)
  }
  const damaged = await stored.get(a.entryUrl)!.clone().formData()
  damaged.set('assets/main.js', new Blob(['changed']))
  stored.set(a.entryUrl, new Response(damaged))
  assert.equal((await adapter.inspect(a)).state, 'damaged')
  await assert.rejects(adapter.prepare(a))
  assert.equal(await adapter.prepare(b), 'ready')
  browser.onLine = true
  network.set(a.entryUrl + 'assets/main.js', 'main')
  assert.equal(await adapter.prepare(a), 'ready')
  await adapter.remove(a)
  assert.equal((await adapter.inspect(a)).state, 'missing')
  quota = false
  assert.equal(await adapter.prepare(a), 'unsupported')
  assert.equal((await adapter.open(a, 'network')).bundle?.size, 2)
  network.set(a.entryUrl + 'artifact.json', network.get(b.entryUrl + 'artifact.json')!)
  await assert.rejects(adapter.prepare(a))
})
