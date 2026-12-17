import type { NativeViewHost } from '../src/core/app-runtime/containers/native'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { nativeContainers } from '../src/core/app-runtime/containers/native'
import { runtimeRequests } from '../src/core/app-runtime/containers/requests'

test('a new view cannot receive messages or termination events from its predecessor', () => {
  const commands: Parameters<NativeViewHost['post']>[0][] = []
  const host = nativeContainers({ post: (cmd) => commands.push(cmd) })
  const old = host.create(true)
  const events: unknown[] = []
  const receive = (msg: unknown) => events.push(msg)
  const lost = () => events.push('lost')
  old.transport.start({}, receive, lost)
  old.transport.close(true)
  old.transport.close(true)
  const active = host.create(true)
  active.transport.start({}, receive, lost)
  const [first, close, next] = commands
  assert.equal(close.action, 'close')
  assert.notEqual(first.id, next.id)
  old.focus()
  old.transport.send({})
  host.receive(first.id, 'late')
  host.receive(first.id, null, true)
  host.receive(next.id, 'live')
  host.receive(next.id, null, true)
  host.receive(next.id, 'late')
  assert.deepEqual(events, ['live', 'lost'])
  assert.equal(commands.length, 3)
  assert.throws(() => old.transport.start({}, receive, lost))
})

test('a detached native handler fails once and cannot strand cleanup', async () => {
  const host = nativeContainers({ post() {
    throw new Error('detached')
  } })
  const view = host.create(false)
  let lost = 0
  view.transport.start({}, () => assert.fail(), () => lost++)
  await Promise.resolve()
  view.transport.close(true)
  assert.equal(lost, 1)
})

test('shutdown cancels in-flight requests and suppresses replies from an old transport', async () => {
  const gate = Promise.withResolvers<void>()
  let signal: AbortSignal | undefined
  const replies: object[] = []
  const queue = runtimeRequests({
    async call<T>(_method, _args, options) {
      signal = options?.signal
      await gate.promise
      return 7 as T
    },
  }, { send: (value) => replies.push(value) }, () => true)
  const request = { type: 'request', id: 'r', method: 'storage.get', args: { key: 'x' } } as const
  const pending = queue.dispatch(request)
  assert.ok(queue.busy)
  queue.stop()
  assert.ok(signal?.aborted)
  gate.resolve()
  await pending
  await queue.dispatch(request)
  assert.equal(queue.busy, false)
  assert.deepEqual(replies, [])
})

test('a cancelled migration wait cannot publish a write or affect another instance', async () => {
  const gate = Promise.withResolvers<void>()
  const writes: unknown[] = []
  const queue = () => runtimeRequests({
    async call<T>(_method, args) {
      writes.push(args)
      return undefined as T
    },
  }, { send() {} }, () => true, () => gate.promise)
  const a = queue()
  const b = queue()
  const request = { type: 'request', id: 'same', method: 'storage.set', args: { value: 'a' } } as const
  const pending = [a.dispatch(request), b.dispatch({ ...request, args: { value: 'b' } })]
  a.cancel('same')
  gate.resolve()
  await Promise.all(pending)
  assert.deepEqual(writes, [{ value: 'b' }])
})

test('ready in the background sleeps until visible and cannot wake after retirement', async (t) => {
  const { runtimeLifetime } = await import('../src/core/app-runtime/containers/runtime')
  const document = Object.assign(new EventTarget(), { hidden: true })
  const window = new EventTarget()
  const original = { document: globalThis.document, window: globalThis.window }
  Object.assign(globalThis, { document, window })
  t.after(() => {
    Object.assign(globalThis, original)
  })
  const probes: object[] = []
  const sleeps: boolean[] = []
  const lifetime = runtimeLifetime({
    start() {},
    send(message) {
      probes.push(message)
    },
    close() {},
  }, {
    visible: () => true,
    stalled(value) {
      assert.equal(value, false)
    },
    discarded() {
      assert.fail()
    },
  })
  assert.equal(lifetime.phase, 'starting')
  lifetime.ready(true, { sleep: (value) => sleeps.push(value) })
  assert.equal(lifetime.phase, 'sleeping')
  assert.equal(probes.length, 0)
  document.hidden = false
  document.dispatchEvent(new Event('visibilitychange'))
  assert.equal(lifetime.phase, 'running')
  assert.equal(probes.length, 1)
  lifetime.stop()
  document.hidden = true
  document.dispatchEvent(new Event('visibilitychange'))
  lifetime.ready(true)
  assert.equal(lifetime.phase, 'closed')
  assert.deepEqual(sleeps, [true, false])
})

test('legacy SDK without heartbeat or resource support has no probes or forced reclamation', async () => {
  const { runtimeLifetime } = await import('../src/core/app-runtime/containers/runtime')
  const lifetime = runtimeLifetime({
    start() {},
    send() {
      assert.fail()
    },
    close() {},
  }, {
    visible: () => true,
    stalled() {
      assert.fail()
    },
    discarded() {
      assert.fail()
    },
  })
  lifetime.ready(false)
  assert.equal(lifetime.phase, 'running')
  lifetime.stop()
})
