import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { bundleDesktopApplications } from './bundle-desktop-applications.mjs'
import { stageDesktopCandidate } from './desktop-release.mjs'
import { readRelease, readReleaseJson, ReleaseReadError } from './release-read.mjs'

async function desktopFixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'desktop-download-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const hash = (value) => createHash('sha256').update(value).digest('hex')
  const origin = 'https://apps.example.test'
  const files = { 'index.html': hash('home'), 'assets/main.js': hash('script') }
  const digest = hash(JSON.stringify(files))
  const entryUrl = origin + '/notes/' + digest + '/'
  const applications = [{ appId: 'notes', runtime: { integrity: 'sha256-' + digest, entryUrl } }]
  const manifest = { protocol: 1, appId: 'notes', files, digest }
  const guests = { protocol: 1, applications }
  return { directory, origin, applications, guests, digest, manifest, entryUrl }
}

test('Mac packaging retries only the interrupted resource and never appends a partial body', async (t) => {
  const { directory, origin, applications, guests, digest, manifest, entryUrl } = await desktopFixture(t)
  const calls = []
  const pauses = []
  const warnings = []
  const signals = new Set()
  const options = {
    pause: async (ms) => pauses.push(ms),
    warn: (text) => warnings.push(text),
    request: async (url, init) => {
      assert.equal(init.method, 'GET')
      assert.equal(init.redirect, 'error')
      assert.equal(init.headers, undefined)
      assert.ok(init.signal instanceof AbortSignal)
      signals.add(init.signal)
      const name = url.slice(entryUrl.length)
      calls.push(name)
      if (name === 'artifact.json') {
        return Response.json(manifest)
      }
      if (name === 'index.html') {
        return new Response('home')
      }
      if (calls.length === 3) {
        throw new TypeError('fetch failed', { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } })
      }
      if (calls.length === 4) {
        return new Response('service temporarily unavailable', { status: 503 })
      }
      if (calls.length === 5) {
        return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(Buffer.from('partial'))
          },
          pull(controller) {
            controller.error(new TypeError('terminated', { cause: { code: 'UND_ERR_SOCKET' } }))
          },
        }))
      }
      return new Response('script')
    },
  }
  await bundleDesktopApplications(directory, origin, applications, guests, options)
  assert.deepEqual(calls, ['artifact.json', 'index.html', ...Array.from({ length: 4 }).fill('assets/main.js')])
  assert.equal(signals.size, calls.length)
  assert.deepEqual(pauses, [1000, 2000, 4000])
  assert.ok(warnings.every((line) => line.includes('notes/assets/main.js') && line.includes('apps.example.test')))
  assert.match(warnings.join('\n'), /UND_ERR_CONNECT_TIMEOUT.*\n.*HTTP 503.*\n.*UND_ERR_SOCKET/)
  assert.equal(await readFile(path.join(directory, 'notes', digest, 'assets/main.js'), 'utf8'), 'script')
  assert.deepEqual(JSON.parse(await readFile(path.join(directory, 'index.json'))), guests)

  const before = calls.length
  const valid = options.request
  options.request = async (url, init) => url.endsWith('main.js') ? new Response('tampered') : valid(url, init)
  await assert.rejects(bundleDesktopApplications(directory, origin, applications, guests, options), /文件摘要不匹配 assets\/main.js/)
  assert.equal(calls.length, before + 2)
  assert.equal(pauses.length, 3)
  await assert.rejects(readFile(path.join(directory, 'index.json')), { code: 'ENOENT' })
  await assert.rejects(readFile(path.join(directory, 'notes', digest + '.complete')), { code: 'ENOENT' })
})

test('after CDN connection retries Mac packaging verifies the same anonymous OSS objects and preserves published URLs', async (t) => {
  const { directory, origin, applications, guests, digest, manifest, entryUrl } = await desktopFixture(t)
  const deployment = { DEPLOY_DOMAIN: 'example.test', OSS_REGION: 'cn-hangzhou', OSS_ENDPOINT: 'https://untrusted.test' }
  const direct = 'https://tboxos-app.oss-cn-hangzhou.aliyuncs.com/notes/' + digest + '/'
  const calls = []
  const warnings = []
  let script = 'script'
  const options = {
    deployment,
    pause: async () => {},
    warn: (text) => warnings.push(text),
    request: async (url, init) => {
      calls.push(url)
      assert.equal(init.headers, undefined)
      assert.equal(init.redirect, 'error')
      if (url.startsWith(entryUrl)) {
        throw new TypeError('fetch failed', { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } })
      }
      if (url === direct + 'artifact.json') {
        return Response.json(manifest)
      }
      return new Response(url === direct + 'index.html' ? 'home' : script)
    },
  }
  await bundleDesktopApplications(directory, origin, applications, guests, options)
  assert.deepEqual(calls, [...Array.from({ length: 4 }).fill(entryUrl + 'artifact.json'), direct + 'artifact.json', direct + 'index.html', direct + 'assets/main.js'])
  assert.equal(warnings.length, 4)
  assert.match(warnings.at(-1), /UND_ERR_CONNECT_TIMEOUT.*公开 OSS/)
  assert.deepEqual(JSON.parse(await readFile(path.join(directory, 'index.json'))), guests)
  script = 'modified'
  await assert.rejects(bundleDesktopApplications(directory, origin, applications, guests, options), /文件摘要不匹配/)
  await assert.rejects(readFile(path.join(directory, 'notes', digest + '.complete')), { code: 'ENOENT' })
})

test('Mac packaging never switches hosts for HTTP, TLS, redirects or another deployment', async (t) => {
  const { directory, origin, applications, guests, entryUrl } = await desktopFixture(t)
  for (const [failure, expected, attempts] of [
    [403, /HTTP 403/, 1],
    [404, /HTTP 404/, 1],
    [503, /HTTP 503/, 4],
    ['CERT_HAS_EXPIRED', /CERT_HAS_EXPIRED/, 1],
    [new Error('unexpected redirect'), /NetworkError/, 1],
    ['ECONNRESET', /ECONNRESET/, 4],
  ]) {
    const calls = []
    await assert.rejects(bundleDesktopApplications(directory, origin, applications, guests, {
      deployment: { DEPLOY_DOMAIN: failure === 'ECONNRESET' ? 'other.test' : 'example.test', OSS_REGION: 'cn-hangzhou' },
      pause: async () => {},
      warn() {},
      request: async (url) => {
        calls.push(url)
        if (typeof failure === 'number') {
          return new Response('rejected', { status: failure })
        }
        throw new TypeError('fetch failed', { cause: failure instanceof Error ? failure : { code: failure } })
      },
    }), expected)
    assert.deepEqual(calls, Array.from({ length: attempts }).fill(entryUrl + 'artifact.json'))
  }
})

test('release downloads do not retry permanent failures or include credentials and response bodies in errors', async () => {
  const url = 'https://static.example.test/private-object?signature=secret'
  for (const [request, expected] of [
    [() => new Response('private details', { status: 403 }), /HTTP 403/],
    [() => new Response('private details', { status: 404 }), /HTTP 404/],
    [() => {
      throw new TypeError('secret', { cause: { code: 'CERT_HAS_EXPIRED' } })
    }, /CERT_HAS_EXPIRED/],
    [() => new Response('large payload'), /大小限制/],
    [() => new Response('secret'), /JSON/],
  ]) {
    let attempts = 0
    await assert.rejects(readReleaseJson(url, {
      label: '已发布的主界面包',
      limit: 8,
      request: () => {
        attempts++
        return request()
      },
      pause: () => assert.fail('permanent failure was retried'),
    }), (error) => {
      assert.ok(error instanceof ReleaseReadError)
      assert.match(error.message, expected)
      assert.doesNotMatch(error.message, /private|secret|signature|large payload/)
      return true
    })
    assert.equal(attempts, 1)
  }
})

test('desktop catalog GET retries stop at four attempts and preserve safe diagnostic context', async () => {
  const warnings = []
  let attempts = 0
  await assert.rejects(readRelease('https://api.example.test/path?private-key', {
    label: '/system-builds/desktop/applications',
    headers: { Authorization: 'Bearer private-token' },
    request: async (url, init) => {
      attempts++
      assert.equal(init.headers.Authorization, 'Bearer private-token')
      if (attempts === 1) {
        throw new TypeError('fetch failed')
      }
      if (attempts === 2) {
        return new Response('private message', { status: 429 })
      }
      throw new DOMException('private message', 'TimeoutError')
    },
    pause: async () => {},
    warn: (line) => warnings.push(line),
  }), (error) => {
    assert.match(error.message, /desktop\/applications.*api\.example\.test.*TimeoutError.*4 次/)
    assert.doesNotMatch([...warnings, error.message].join(' '), /private|Bearer/)
    return true
  })
  assert.equal(attempts, 4)
  assert.equal(warnings.length, 3)
})

test('one candidate binds both Mac installers and both update archives after all uploads succeed', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'desktop-staging-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const files = {}
  for (const name of ['ui', 'core', 'intel', 'armDmg', 'intelDmg']) {
    files[name] = path.join(dir, name)
    await writeFile(files[name], name)
    await writeFile(files[name] + '.sig', 'signature-' + name)
  }
  const reservation = { build: 'build', ui: '1.3.2', core: '1.0.3', base: null }
  const uploaded = new Map()
  const client = { async put(key, bytes) {
    uploaded.set(bytes.toString(), key)
  } }
  let candidate
  await stageDesktopCandidate(reservation, files, client, (body) => {
    candidate = body
  })
  assert.equal(uploaded.size, 5)
  for (const [name, artifact, extension] of [
    ['core', candidate.core, 'app.tar.gz'],
    ['intel', candidate.core.distribution.intel, 'app.tar.gz'],
    ['armDmg', candidate.core.distribution.installers.aarch64, 'dmg'],
    ['intelDmg', candidate.core.distribution.installers.x86_64, 'dmg'],
    ['ui', candidate.ui, 'json'],
  ]) {
    assert.equal(artifact.signature, 'signature-' + name)
    assert.equal(uploaded.get(name), 'desktop-candidates/build/' + artifact.digest + '.' + extension)
  }
  await assert.rejects(stageDesktopCandidate(reservation, { ...files, intelDmg: path.join(dir, 'absent') }, client, () => assert.fail('registered an incomplete build')), { code: 'ENOENT' })
})
