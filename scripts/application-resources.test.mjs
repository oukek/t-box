import assert from 'node:assert/strict'
import { createHash, webcrypto } from 'node:crypto'
import test from 'node:test'
import vm from 'node:vm'
import { createOfflineWorker } from './offline-worker.mjs'
import { createResourceInstaller } from './resource-installer.mjs'
import { verifyWebAccess } from './verify-application-cors.mjs'

const sha = (value) => createHash('sha256').update(value).digest('hex')
function fixture(corrupt = false) {
  const contents = { 'index.html': '<html>verified</html>', 'assets/main.js': 'console.log(1)', 'tbox-offline-sw.js': '/* worker */' }
  const files = Object.fromEntries(Object.entries(contents).map(([path, value]) => [path, sha(value)]))
  const digest = sha(JSON.stringify(files))
  const base = `https://apps.test/notes/${digest}/`
  const stores = new Map([['previous', new Map([['healthy', new Response('previous')]])]])
  const caches = {
    async open(name) {
      if (!stores.has(name)) {
        stores.set(name, new Map())
      }
      const values = stores.get(name)
      return { async match(key) {
        return values.get(key)?.clone()
      }, async put(key, response) {
        values.set(key, response.clone())
      } }
    },
    async delete(name) {
      return stores.delete(name)
    },
    async keys() {
      return [...stores.keys()]
    },
  }
  let fetched = 0
  let offline = false
  const registration = { scope: base, active: { state: 'activated' }, async unregister() {
    return true
  } }
  async function run(remove = false, action = 'prepare') {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('installer hung')), 1000)
      const messages = []
      const context = vm.createContext({
        location: { href: `${base}tbox-resource.html?host=https://host.test&nonce=fixture&action=${action}${remove ? '&remove=1' : ''}` },
        parent: { postMessage(value, origin) {
          assert.equal(origin, 'https://host.test')
          messages.push(value)
          if (['ready', 'failed', 'removed', 'inspected'].includes(value.status)) {
            clearTimeout(timer)
            resolve(messages)
          }
        } },
        isSecureContext: true,
        navigator: { get onLine() {
          return !offline
        }, serviceWorker: { async getRegistration() {
          return registration
        }, async register() {
          throw new Error('cached worker must not hit network')
        } } },
        caches,
        crypto: webcrypto,
        TextEncoder,
        Uint8Array,
        URL,
        Response,
        Headers,
        AbortSignal,
        setTimeout,
        clearTimeout,
        fetch: async (url, options) => {
          fetched++
          if (offline) {
            throw new Error('offline')
          }
          assert.equal(options.credentials, 'omit')
          assert.equal(options.redirect, 'error')
          const path = String(url).slice(base.length)
          return new Response(path === 'artifact.json' ? JSON.stringify({ protocol: 1, appId: 'notes', digest, files }) : corrupt && path.endsWith('.js') ? 'corrupted' : contents[path])
        },
      })
      vm.runInContext(createResourceInstaller(), context)
    })
  }
  return { run, stores, caches, base, digest, get fetched() {
    return fetched
  }, offline() {
    offline = true
  } }
}
test('web resource installer verifies a complete package, reports real progress, reuses it offline and explicitly repairs its own scope', async () => {
  const f = fixture()
  const messages = await f.run()
  assert.equal(messages.at(-1).status, 'ready')
  assert.equal(messages.filter((m) => m.status === 'progress').length, 3)
  const count = f.fetched
  f.offline()
  assert.equal((await f.run()).at(-1).status, 'ready')
  assert.equal(f.fetched, count, 'neither the manifest nor worker registration waits for the network on a cached launch')
  assert.equal((await f.run(true)).at(-1).status, 'removed')
  assert.ok(f.stores.has('previous'))
  assert.ok(!f.stores.has(`tbox-package-v1:${new URL(f.base).pathname}`))
})
test('a corrupt web download never publishes its completion marker or destroys the previous healthy version', async () => {
  const f = fixture(true)
  const messages = await f.run()
  assert.equal(messages.at(-1).status, 'failed')
  assert.match(messages.at(-1).message, /校验/)
  assert.ok(f.stores.has('previous'))
  assert.ok(!f.stores.has(`tbox-package-v1:${new URL(f.base).pathname}`))
})
test('a missing package offline fails immediately with an actionable message and never attempts download', async () => {
  const f = fixture()
  f.offline()
  const messages = await f.run()
  assert.equal(messages.at(-1).status, 'failed')
  assert.match(messages.at(-1).message, /联网/)
  assert.equal(f.fetched, 0)
})
test('cached shell opens immediately while other cached host pages bound a hanging navigation', async () => {
  const events = new Map()
  let deadline = 0
  const context = vm.createContext({
    registration: { scope: 'https://host.test/' },
    URL,
    Response,
    AbortController,
    addEventListener: (name, fn) => events.set(name, fn),
    setTimeout: (fn, ms) => {
      deadline = ms
      return setTimeout(fn, 5)
    },
    clearTimeout,
    caches: { async open() {
      return { async match() {
        return new Response('cached host')
      } }
    } },
    fetch: (_request, { signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })),
  })
  vm.runInContext(createOfflineWorker({ version: 'host-fixture', files: ['index.html', 'support.html'].map((path) => ({ path, sha256: sha('cached host') })) }), context)
  let response
  events.get('fetch')({ request: { url: 'https://host.test/', method: 'GET', mode: 'navigate' }, respondWith: (value) => {
    response = value
  } })
  assert.equal(await (await response).text(), 'cached host')
  assert.equal(deadline, 0)
  events.get('fetch')({ request: { url: 'https://host.test/support.html', method: 'GET', mode: 'navigate' }, respondWith: (value) => {
    response = value
  } })
  assert.equal(await (await response).text(), 'cached host')
  assert.equal(deadline, 2000)
})
test('immutable application HTML uses cache first even on a hanging network; API requests are untouched', async () => {
  const events = new Map()
  let network = 0
  const context = vm.createContext({
    registration: { scope: 'https://apps.test/notes/digest/' },
    URL,
    addEventListener: (name, fn) => events.set(name, fn),
    caches: { async open() {
      return { async match() {
        return new Response('cached application')
      } }
    } },
    Response,
    crypto: webcrypto,
    Uint8Array,
    fetch: () => {
      network++
      return new Promise(() => {})
    },
  })
  vm.runInContext(createOfflineWorker({ version: 'fixture', application: true, files: [{ path: 'index.html', sha256: sha('cached application') }] }), context)
  let response
  events.get('fetch')({ request: { url: 'https://apps.test/notes/digest/', method: 'GET', mode: 'navigate' }, respondWith: (value) => {
    response = value
  } })
  assert.equal(await (await response).text(), 'cached application')
  assert.equal(network, 0)
  let intercepted = false
  events.get('fetch')({ request: { url: 'https://apps.test/api/v1/private', method: 'GET' }, respondWith: () => {
    intercepted = true
  } })
  assert.equal(intercepted, false)
})

test('PWA share target preserves text and file bytes, rejects oversized input and leaves application workers isolated', async () => {
  const events = new Map()
  const shares = new Map()
  const cache = {
    keys: async () => [...shares.keys()],
    match: async (key) => shares.get(key)?.clone(),
    put: async (key, value) => {
      shares.set(key, value)
    },
  }
  const context = vm.createContext({ registration: { scope: 'https://host.test/' }, URL, Response, crypto: webcrypto, addEventListener: (name, fn) => events.set(name, fn), caches: { open: async () => cache } })
  const build = (application) => vm.runInContext(createOfflineWorker({ version: 'fixture', files: [], application }), context)
  const receive = (data) => {
    let handled
    events.get('fetch')({ request: new Request('https://host.test/receive-share', { method: 'POST', body: data }), respondWith(value) {
      handled = value
    } })
    return handled
  }
  const data = new FormData()
  data.append('text', '分享的文字')
  data.append('files', new File(['文件内容'], '示例.txt', { type: 'text/plain' }))
  build(false)
  const redirect = await receive(data)
  assert.equal(redirect.status, 303)
  const id = new URL(redirect.headers.get('location')).hash.slice('#receive-share='.length)
  const saved = await (await cache.match('https://host.test/__incoming/' + id)).formData()
  assert.equal(saved.get('text'), '分享的文字')
  assert.equal(await saved.get('files').text(), '文件内容')
  data.set('text', 'a'.repeat(60001))
  assert.equal((await receive(data)).status, 413)
  build(true)
  assert.equal(receive(data), undefined)
})

test('offline inspection hashes both caches and repair survives an interrupted download', async () => {
  const f = fixture()
  await f.run()
  const scope = new URL(f.base).pathname
  const files = f.stores.get('tbox-package-v1:' + scope)
  const key = 'tbox-static-v1:' + scope + ':copy'
  const index = f.base + 'index.html'
  const inspect = async (action = 'inspect') => (await f.run(false, action)).at(-1)
  f.stores.set(key, new Map([[index, files.get(index).clone()]]))
  assert.ok((await inspect()).redundant > 0)
  assert.equal((await inspect('trim')).redundant, 0)
  assert.equal(f.stores.has(key), false)
  files.set(index, new Response('broken'))
  assert.equal((await inspect()).state, 'damaged')
  assert.equal((await inspect('repair')).status, 'ready')
  f.offline()
  assert.equal((await inspect('repair')).status, 'failed')
  assert.equal((await inspect()).state, 'ready')
  assert.ok(f.stores.has('previous'))
})

test('only a first shell activation claims the initial page for lazy offline window modules', async () => {
  for (const [application, existing, expected] of [[false, false, 1], [false, true, 0], [true, false, 0]]) {
    const events = new Map()
    let claimed = 0
    const context = vm.createContext({
      registration: { scope: 'https://host.test/' },
      URL,
      addEventListener: (key, listener) => events.set(key, listener),
      clients: { claim: async () => claimed++ },
      caches: { keys: async () => existing ? ['tbox-static-v1:/:old'] : [] },
    })
    vm.runInContext(createOfflineWorker({ version: 'new', application, files: [] }), context)
    let activated
    events.get('activate')({ waitUntil: (task) => {
      activated = task
    } })
    await activated
    assert.equal(claimed, expected)
  }
})

test('release preflight checks CORS for the manifest and every file without credentials', async () => {
  const origin = 'https://apps.test'
  const host = 'https://host.test'
  const digest = sha('release')
  const base = `${origin}/notes/${digest}/`
  class Verifier {
    constructor(source, fetcher) {
      assert.equal(source, origin)
      this.read = fetcher
    }

    async verify(id, hash) {
      assert.equal(id, 'notes')
      assert.equal(hash, digest)
      for (const path of ['artifact.json', 'index.html', 'app.js', 'icon.svg']) {
        await this.read(base + path, { cache: 'no-store' })
      }
      return { fileCount: 3 }
    }
  }
  const runtime = { type: 'web', entryUrl: base, integrity: 'sha256-' + digest }
  const allowed = { 'artifact.json': '*', 'index.html': host, 'icon.svg': 'https://other.test' }
  const check = () => verifyWebAccess(Verifier, origin, host, 'notes', runtime, async (url, options) => {
    assert.deepEqual(options, { cache: 'no-store', credentials: 'omit', redirect: 'error', headers: { Origin: host } })
    const value = allowed[url.slice(base.length)]
    return new Response(null, { headers: value ? { 'access-control-allow-origin': value } : {} })
  })
  assert.deepEqual(await check(), { requests: 4, denied: ['app.js', 'icon.svg'] })
  allowed['app.js'] = '*'
  allowed['icon.svg'] = host
  assert.deepEqual(await check(), { requests: 4, denied: [] })
})

test('release preflight rejects mismatched artifact origin, application, digest and missing release', async () => {
  const origin = 'https://apps.test'
  const host = 'https://host.test'
  const digest = sha('release')
  const runtime = { type: 'web', entryUrl: `${origin}/notes/${digest}/`, integrity: 'sha256-' + digest }
  for (const release of [
    { ...runtime, entryUrl: runtime.entryUrl.replace(origin, host) },
    { ...runtime, entryUrl: runtime.entryUrl.replace('/notes/', '/todo/') },
    { ...runtime, integrity: 'sha256-' + sha('other') },
    undefined,
  ]) {
    await assert.rejects(verifyWebAccess(null, origin, host, 'notes', release), /应用地址或摘要/)
  }
})
