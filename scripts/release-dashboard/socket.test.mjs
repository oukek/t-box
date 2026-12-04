import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import test from 'node:test'
import { WebSocket } from 'ws'
import { createSocketServer } from './socket.mjs'

async function fixture(t) {
  const server = createServer()
  let origin
  let calls = 0
  const hub = createSocketServer(server, {
    origin: () => origin,
    token: 'test-secret',
    connect(peer) {
      peer.event('initial', { status: 'stopped', lines: ['retained log'] })
    },
    async request(method, params) {
      if (method !== 'start') {
        throw new Error('Unknown operation')
      }
      calls++
      return { calls, echo: params.value }
    },
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  origin = `http://127.0.0.1:${server.address().port}`
  t.after(async () => {
    hub.close()
    await new Promise((resolve) => server.close(resolve))
  })
  return { origin, url: origin.replace('http:', 'ws:') + '/socket', hub, calls: () => calls }
}
function client(f, token = 'test-secret', origin = f.origin) {
  const ws = new WebSocket(f.url, token, { origin })
  const messages = []
  let resolveInitial
  const initial = new Promise((resolve) => {
    resolveInitial = resolve
  })
  ws.on('message', (data) => {
    const value = JSON.parse(data)
    messages.push(value)
    if (value.type === 'initial') {
      resolveInitial(value)
    }
  })
  return { ws, messages, initial }
}
async function message(ws, predicate) {
  for await (const [raw] of (await import('node:events')).on(ws, 'message')) {
    const value = JSON.parse(raw)
    if (predicate(value)) {
      return value
    }
  }
}
test('socket rejects foreign origins and invalid tokens before accepting commands', async (t) => {
  const f = await fixture(t)
  for (const [token, origin] of [['test-secret', 'https://evil.test'], ['wrong-token', f.origin]]) {
    const { ws } = client(f, token, origin)
    const [error] = await once(ws, 'error')
    assert.match(error.message, /403/)
  }
  assert.equal(f.calls(), 0)
})
test('socket pushes snapshots, handles correlated commands/errors, and reconnect does not repeat mutations', async (t) => {
  const f = await fixture(t)
  const { ws, initial } = client(f)
  await once(ws, 'open')
  // Wait for the snapshot independently of the upgrade packet.
  assert.deepEqual(await initial, { type: 'initial', value: { status: 'stopped', lines: ['retained log'] } })
  const result = message(ws, (m) => m.id === 1)
  ws.send(JSON.stringify({ id: 1, method: 'start', params: { value: 'fixture' } }))
  assert.deepEqual(await result, { id: 1, value: { calls: 1, echo: 'fixture' } })
  const failure = message(ws, (m) => m.id === 2)
  ws.send(JSON.stringify({ id: 2, method: 'unknown' }))
  assert.equal((await failure).error, 'Unknown operation')
  const pushed = message(ws, (m) => m.type === 'release')
  for (const peer of f.hub.peers) {
    peer.event('release', { prompt: { id: 'confirm-1' } })
  }
  assert.equal((await pushed).value.prompt.id, 'confirm-1')
  ws.close()
  await once(ws, 'close')
  const second = client(f)
  await once(second.ws, 'open')
  assert.equal(f.calls(), 1)
  assert.equal((await second.initial).type, 'initial')
})
test('malformed messages close the connection without invoking operations', async (t) => {
  const f = await fixture(t)
  const { ws } = client(f)
  await once(ws, 'open')
  ws.send('not json')
  const [code] = await once(ws, 'close')
  assert.equal(code, 1008)
  assert.equal(f.calls(), 0)
})
