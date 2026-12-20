import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applicationPayloadLimit } from '@t-box/app-contracts'
import { AppSdkError, createAppClient } from '../dist/index.js'

function fixture(handler = async () => null) {
  const listeners = new Set()
  const calls = []
  let closeCount = 0
  const transport = {
    async call(method, args, options) {
      calls.push({ method, args, options })
      return handler(method, args, options)
    },
    listen(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    close() {
      closeCount++
    },
  }
  return {
    client: createAppClient(transport),
    calls,
    listeners,
    emit(name, data) {
      for (const listener of listeners) {
        listener({ type: 'event', name, data })
      }
    },
    get closeCount() {
      return closeCount
    },
  }
}
test('native writes preserve explicit request keys and shortcut requests never contain host credentials', async () => {
  const f = fixture(async () => ({ status: 'saved', id: 'fixture-id' }))
  const event = { title: '日程', startAt: '2026-11-01T10:00:00+08:00', endAt: '2026-11-01T11:00:00+08:00' }
  await f.client.device.calendar.create(event, { idempotencyKey: 'native-stable-1' })
  assert.equal(f.calls[0].method, 'device.invoke')
  assert.equal(f.calls[0].options.idempotencyKey, 'native-stable-1')
  assert.deepEqual(f.calls[0].args, { capability: 'calendar.create', arguments: event })
  const template = { title: '常用计算', actionId: 'calculate', actionVersion: 1, arguments: { kind: 'basic', values: { expression: '1+1' } } }
  await f.client.automation.saveShortcut(template)
  assert.deepEqual(f.calls[1].args, template)
  assert.equal(f.calls[1].method, 'automation.saveShortcut')
  assert.equal('scope' in f.calls[1].args, false)
  assert.equal('token' in f.calls[1].args, false)
  f.client.dispose()
})
test('private files use domain-scoped ports and return Blobs without URLs or credentials', async () => {
  const file = {
    id: 'private-photo',
    name: '照片.png',
    mimeType: 'image/png',
    size: 3,
    source: 'uploaded',
    createdAt: '2026-10-20T00:00:00.000Z',
  }
  const f = fixture(async (method) =>
    method === 'files.private.read'
      ? { file, base64: btoa('abc') }
      : method === 'files.private.pick'
        ? [file]
        : file,
  )
  const scope = { type: 'creative', id: 'baby-id' }
  assert.deepEqual(
    await f.client.files.private.pick(scope, { multiple: true }),
    [file],
  )
  assert.deepEqual(f.calls[0].args, { scope, options: { multiple: true } })
  await f.client.files.private.upload(
    scope,
    Object.assign(new Blob(['abc']), { name: '照片.png' }),
  )
  assert.equal(f.calls[1].method, 'files.private.upload')
  assert.deepEqual(f.calls[1].args, {
    scope,
    file: { name: '照片.png', base64: btoa('abc') },
  })
  const result = await f.client.files.private.read(file.id, { original: true })
  assert.equal(await result.blob.text(), 'abc')
  assert.deepEqual(f.calls[2].args, { id: file.id, original: true })
  assert.equal('url' in result, false)
  f.client.dispose()
})
test('app API passes cancellation and explicit idempotency without exposing credentials', async () => {
  const f = fixture(async () => ({ value: 42 }))
  assert.deepEqual(
    await f.client.api.invoke(
      'calculate',
      { expression: '6*7' },
      { idempotencyKey: 'retry-1' },
    ),
    { value: 42 },
  )
  assert.equal(f.calls[0].method, 'api.invoke')
  assert.deepEqual(f.calls[0].args, {
    method: 'calculate',
    arguments: { expression: '6*7' },
  })
  assert.equal(f.calls[0].options.idempotencyKey, 'retry-1')
  assert.ok(f.calls[0].options.signal instanceof AbortSignal)
  assert.equal('token' in f.client.auth, false)
  f.client.dispose()
})
test('structured authorization errors retain code and status', async () => {
  const f = fixture(async () => {
    // eslint-disable-next-line no-throw-literal -- Hosts may reject with structured non-Error payloads.
    throw { code: 'APP_PERMISSION_DENIED', message: '无权限', status: 403 }
  })
  await assert.rejects(
    f.client.api.invoke('write', {}),
    (e) =>
      e instanceof AppSdkError &&
      e.code === 'APP_PERMISSION_DENIED' &&
      e.status === 403,
  )
  f.client.dispose()
})
test('ensureSignedIn refuses restoring or logged-out identity', async () => {
  for (const status of ['restoring', 'signed_out']) {
    const f = fixture(async () => ({ status, subject: null }))
    await assert.rejects(
      f.client.auth.ensureSignedIn(),
      (e) => e.code === 'AUTH_REQUIRED',
    )
    f.client.dispose()
  }
})
test('cancelled request settles even when transport ignores abort', async () => {
  const f = fixture(() => new Promise(() => {}))
  const controller = new AbortController()
  const result = f.client.api.invoke('slow', {}, { signal: controller.signal })
  controller.abort()
  await assert.rejects(result, (e) => e.code === 'REQUEST_CANCELLED')
  assert.equal(f.calls[0].options.signal.aborted, true)
  f.client.dispose()
})
test('pre-aborted request never reaches transport', async () => {
  const f = fixture()
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    f.client.api.invoke('write', {}, { signal: controller.signal }),
    (e) => e.code === 'REQUEST_CANCELLED',
  )
  assert.equal(f.calls.length, 0)
  f.client.dispose()
})
test('timeout never automatically retries a write', async () => {
  const f = fixture(() => new Promise(() => {}))
  await assert.rejects(
    f.client.api.invoke('write', {}, { timeoutMs: 5 }),
    (e) => e.code === 'REQUEST_TIMEOUT',
  )
  assert.equal(f.calls.length, 1)
  f.client.dispose()
})
test('logout cancels in-flight operations and notifies subscribers', async () => {
  const f = fixture(() => new Promise(() => {}))
  let session
  const stop = f.client.auth.onChange((value) => {
    session = value
  })
  const result = f.client.api.invoke('write', {})
  f.emit('auth.changed', { status: 'signed_out', subject: null })
  await assert.rejects(result, (e) => e.code === 'SESSION_CHANGED')
  assert.deepEqual(session, { status: 'signed_out', subject: null })
  stop()
  f.client.dispose()
})
test('dispose is idempotent and cancels pending calls and transport listeners', async () => {
  const f = fixture(() => new Promise(() => {}))
  let reason
  f.client.runtime.onClose((e) => {
    reason = e
  })
  const result = f.client.api.invoke('write', {})
  f.client.dispose()
  f.client.dispose()
  await assert.rejects(result, (e) => e.code === 'APP_CLOSED')
  await assert.rejects(
    f.client.storage.get('key'),
    (e) => e.code === 'APP_CLOSED',
  )
  assert.equal(reason.code, 'APP_CLOSED')
  assert.equal(f.closeCount, 1)
  assert.equal(f.listeners.size, 0)
})
test('events arriving before subscription acknowledgment are delivered in order', async () => {
  const values = []
  const f = fixture(async (method, args) => {
    if (method === 'events.subscribe') {
      f.emit('app.event', { subscriptionId: args.subscriptionId, value: 1 })
      f.emit('app.event', { subscriptionId: args.subscriptionId, value: 2 })
    }
    return null
  })
  const stop = await f.client.events.subscribe('books', {}, (value) =>
    values.push(value))
  const id = f.calls[0].args.subscriptionId
  stop()
  stop()
  f.emit('app.event', { subscriptionId: id, value: 3 })
  assert.deepEqual(values, [1, 2])
  assert.equal(
    f.calls.filter((c) => c.method === 'events.unsubscribe').length,
    1,
  )
  f.client.dispose()
})
test('runtime closure clears event subscriptions and notifies lifecycle', async () => {
  const f = fixture()
  const values = []
  const controller = new AbortController()
  await f.client.events.subscribe('books', {}, (value) => values.push(value), {
    signal: controller.signal,
  })
  const id = f.calls[0].args.subscriptionId
  f.emit('runtime.closed', { code: 'APP_RUNTIME_EXPIRED', message: '已卸载' })
  f.emit('app.event', { subscriptionId: id, value: 'late' })
  controller.abort()
  await assert.rejects(
    f.client.runtime.getContext(),
    (e) => e.code === 'APP_CLOSED',
  )
  assert.deepEqual(values, [])
  assert.equal(f.closeCount, 1)
  assert.equal(
    f.calls.filter((c) => c.method === 'events.unsubscribe').length,
    0,
  )
})
test('session switch retires subscriptions and reports the reason', async () => {
  const f = fixture()
  const values = []
  let error
  await f.client.events.subscribe('books', {}, (value) => values.push(value), {
    onError: (e) => {
      error = e
    },
  })
  const id = f.calls[0].args.subscriptionId
  f.emit('auth.changed', { status: 'signed_in', subject: 'new-user' })
  f.emit('app.event', { subscriptionId: id, value: 'old-account-event' })
  assert.equal(error.code, 'SESSION_CHANGED')
  assert.deepEqual(values, [])
  f.client.dispose()
})
test('failed subscription removes callbacks and performs cleanup', async () => {
  const f = fixture(async (method) => {
    if (method === 'events.subscribe') {
      throw new AppSdkError('PERMISSION_DENIED', '拒绝')
    }
  })
  let received = false
  await assert.rejects(
    f.client.events.subscribe('secret', {}, () => {
      received = true
    }),
    (e) => e.code === 'PERMISSION_DENIED',
  )
  f.emit('app.event', {
    subscriptionId: f.calls[0].args.subscriptionId,
    value: 1,
  })
  assert.equal(received, false)
  f.client.dispose()
})
test('storage CRUD and capability detection use the same public protocol', async () => {
  const f = fixture(async (method) =>
    method === 'runtime.context' ? { capabilities: ['storage.get'] } : null,
  )
  assert.equal(await f.client.runtime.supports('storage.get'), true)
  assert.equal(await f.client.runtime.supports('events.subscribe'), false)
  await f.client.storage.get('a')
  await f.client.storage.set('a', 1)
  await f.client.storage.remove('a')
  assert.deepEqual(
    f.calls.slice(2).map((c) => c.method),
    ['storage.get', 'storage.set', 'storage.remove'],
  )
  f.client.dispose()
})
test('scoped HTTP, stable mutations and resource bindings share the authenticated host transport', async () => {
  const f = fixture(async () => ({ data: { id: 'book' } }))
  await f.client.api.request('/ledgers', { method: 'GET' })
  await f.client.api.mutate('/ledgers/book', 'PATCH', { name: '新名称' })
  await f.client.resources.setBindings([
    { appId: 'ledger', resourceType: 'book', resourceId: 'book' },
  ])
  assert.equal(f.calls[0].method, 'api.request')
  assert.deepEqual(f.calls[1].args, {
    path: '/ledgers/book',
    method: 'PATCH',
    body: { name: '新名称' },
    stable: true,
  })
  assert.equal(f.calls[2].method, 'resources.bindings')
  assert.ok(
    !JSON.stringify(f.calls.map((v) => v.args)).includes('Authorization'),
  )
  f.client.dispose()
})
test('navigation and interaction cancellation events stop on runtime disposal', () => {
  const f = fixture()
  const received = []
  f.client.runtime.onNavigate((params) => received.push(params))
  f.client.runtime.onInteractionCancel(() => received.push('cancelled'))
  f.emit('runtime.navigation', { ledgerId: 'book' })
  f.emit('runtime.interactions.cancelled', {})
  f.client.dispose()
  f.emit('runtime.navigation', { ledgerId: 'stale' })
  assert.deepEqual(received, [{ ledgerId: 'book' }, 'cancelled'])
})
test('reminder SDK delegates fixed operations to the host without receiving native handles', async () => {
  const f = fixture(async () => ({ platform: 'android', state: 'granted' }))
  assert.deepEqual(await f.client.device.reminders('sync'), {
    platform: 'android',
    state: 'granted',
  })
  assert.equal(f.calls[0].method, 'device.reminders')
  assert.deepEqual(f.calls[0].args, { action: 'sync' })
  f.client.dispose()
})
test('file SDK transports bounded binary content and exposes no host file path or bearer token', async () => {
  const file = {
    id: 'fixture',
    name: 'file.bin',
    mimeType: 'application/octet-stream',
    size: 3,
    source: 'uploaded',
    createdAt: '2026-10-15T00:00:00Z',
  }
  const f = fixture(async (method, args) => {
    if (method === 'files.upload') {
      assert.deepEqual(
        Buffer.from(args.base64, 'base64'),
        Buffer.from([0, 128, 255]),
      )
      return file
    }
    return method === 'files.pick'
      ? [file]
      : { file, base64: Buffer.from([0, 128, 255]).toString('base64') }
  })
  const binary = new Blob([new Uint8Array([0, 128, 255])])
  assert.deepEqual(await f.client.files.upload(binary), file)
  assert.deepEqual(await f.client.files.pick({ multiple: true }), [file])
  const content = await f.client.files.read(file.id)
  assert.deepEqual(
    Buffer.from(await content.blob.arrayBuffer()),
    Buffer.from([0, 128, 255]),
  )
  assert.equal(f.calls.length, 3)
  await assert.rejects(f.client.files.upload(new Blob([])), {
    code: 'FILE_SIZE',
  })
  assert.equal(f.calls.length, 3)
  f.client.dispose()
})
test('custom update SDK acknowledges visibility, exposes only current-app market navigation, and cleans up', async () => {
  const f = fixture(async (method) =>
    method === 'updates.getAvailable'
      ? { appId: 'calculator', version: '2.0.0' }
      : null,
  )
  let signal
  let received
  const stop = await f.client.updates.registerPrompt((update, options) => {
    received = update
    signal = options.signal
    return true
  })
  f.emit('runtime.update', {
    promptId: 'first',
    update: { appId: 'calculator', version: '2.0.0' },
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(received.version, '2.0.0')
  assert.deepEqual(
    f.calls.find((call) => call.method === 'updates.respond').args,
    { promptId: 'first', shown: true },
  )
  assert.equal((await f.client.updates.getAvailable()).appId, 'calculator')
  await f.client.updates.openMarket()
  assert.deepEqual(
    f.calls.find((call) => call.method === 'updates.openMarket').args,
    {},
  )
  stop()
  assert.equal(signal.aborted, true)
  assert.equal(f.calls.at(-1).args.enabled, false)
  f.client.dispose()
})
test('rejected custom UI requests fallback and a late UI is cancelled without acknowledgement', async () => {
  const f = fixture()
  let finish
  let signal
  const stop = await f.client.updates.registerPrompt(async (_, options) => {
    signal = options.signal
    return new Promise((resolve) => {
      finish = resolve
    })
  })
  f.emit('runtime.update', {
    promptId: 'slow',
    update: { appId: 'calculator' },
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  f.emit('runtime.update', { promptId: 'slow', update: null })
  finish(true)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(signal.aborted, true)
  assert.equal(
    f.calls.some((call) => call.method === 'updates.respond'),
    false,
  )
  stop()
  await f.client.updates.registerPrompt(() => {
    throw new Error('UI failed')
  })
  f.emit('runtime.update', {
    promptId: 'broken',
    update: { appId: 'calculator' },
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(
    f.calls.find((call) => call.method === 'updates.respond').args,
    { promptId: 'broken', shown: false },
  )
  f.client.dispose()
})
test('bounded app invocation accommodates large project frame sets without expanding control messages', () => {
  assert.equal(applicationPayloadLimit('api.invoke'), 1024 * 1024)
  assert.equal(applicationPayloadLimit('runtime.context'), 64000)
  assert.equal(
    applicationPayloadLimit('files.private.upload'),
    15 * 1024 * 1024,
  )
})

test('system notifications are requested explicitly and scoped by the host', async () => {
  const f = fixture(async () => ({ status: 'submitted' }))
  assert.equal(f.calls.length, 0)
  const message = { title: '导出完成', body: '备份文件已经准备好' }
  assert.deepEqual(await f.client.device.notifications.post(message), { status: 'submitted' })
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0].method, 'device.invoke')
  assert.deepEqual(f.calls[0].args, { capability: 'notifications.post', arguments: message })
  f.client.dispose()
})

test('draft sync retries on recovery, retires only the uploaded revision, and stops on account change', async () => {
  const rows = new Map()
  let sequence = 0
  let online = false
  const fixtureClient = fixture(async (method, args) => {
    if (method === 'workspace.state') {
      return { network: 'offline', visibility: 'active' }
    }
    if (method === 'drafts.list') {
      return [...rows.values()]
    }
    if (method === 'drafts.save') {
      const row = { key: args.key, revision: String(++sequence), value: args.value }
      rows.set(row.key, row)
      return row
    }
    if (method === 'drafts.remove' && rows.get(args.key)?.revision === args.revision) {
      return rows.delete(args.key)
    }
  })
  const sent = []
  const failures = []
  const sync = fixtureClient.client.drafts.synchronize(async (row) => {
    if (!online) {
      throw new Error('offline')
    }
    sent.push(row)
  }, (e) => failures.push(e.message))
  await fixtureClient.client.drafts.save('note', 'draft', null)
  await sync.flush()
  assert.deepEqual(failures, ['offline'])
  assert.equal(rows.size, 1)
  online = true
  fixtureClient.emit('runtime.state', { network: 'reachable', visibility: 'active' })
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(rows.size, 0)
  assert.equal(sent[0].revision, '1')
  fixtureClient.emit('auth.changed', { status: 'signed_out', subject: null })
  await fixtureClient.client.drafts.save('new', 'other account', null)
  await sync.flush()
  assert.equal(sent.length, 1)
  fixtureClient.client.dispose()
})

test('closing a runtime cancels its active draft writer and leaves the same revision for reopening', async () => {
  let draft = { key: 'note', value: 'offline changes', revision: 'stable-revision' }
  const handle = async (method, args) => {
    if (method === 'workspace.state') {
      return { network: 'offline', visibility: 'active' }
    }
    if (method === 'drafts.list') {
      return draft ? [draft] : []
    }
    if (method === 'drafts.remove' && args.revision === draft?.revision) {
      draft = undefined
      return true
    }
  }
  const first = fixture(handle)
  let started
  const writing = new Promise((resolve) => {
    started = resolve
  })
  const errors = []
  const sync = first.client.drafts.synchronize((_draft, signal) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    started(signal)
  }), (error) => errors.push(error))
  const uploading = sync.flush()
  const signal = await writing
  first.emit('runtime.closed', { code: 'APP_RUNTIME_EXPIRED', message: 'expired' })
  await uploading
  assert.equal(signal.aborted, true)
  assert.deepEqual(errors, [])
  assert.equal(draft.revision, 'stable-revision')

  const next = fixture(handle)
  const resumes = []
  const resumed = next.client.drafts.synchronize(async (row, signal) => {
    assert.equal(signal.aborted, false)
    resumes.push(row.revision)
  }, (error) => errors.push(error))
  await resumed.flush()
  assert.deepEqual(resumes, ['stable-revision'])
  assert.equal(draft, undefined)
  next.client.dispose()
})

test('task wait listens before reading and detaches without cancelling host work', async () => {
  let status = 'running'
  const f = fixture(async () => ({ id: 'job', status, result: 'done' }))
  const pending = f.client.tasks.wait('job')
  status = 'completed'
  f.emit('tasks.changed', [{ id: 'job', status }])
  assert.equal(await pending, 'done')
  status = 'failed'
  await assert.rejects(f.client.tasks.wait('job'), { code: 'TASK_FAILED' })
  status = 'cancelled'
  await assert.rejects(f.client.tasks.wait('job'), { code: 'REQUEST_CANCELLED' })
  status = 'running'
  const closing = f.client.tasks.wait('job')
  await new Promise((resolve) => setImmediate(resolve))
  f.client.dispose()
  await assert.rejects(closing, { code: 'APP_CLOSED' })
  assert.ok(f.calls.every((item) => item.method === 'tasks.get'))
})

test('command handlers stay local and expire on unregister, identity change and disposal', async () => {
  const f = fixture(async () => [])
  let count = 0
  const command = { id: 'find', title: '搜索', shortcut: 'Mod+/', run() {
    count++
  } }
  for (const action of ['dispose', 'auth', 'close']) {
    const group = await f.client.commands.register([command])
    const { registrationId, commands } = f.calls.at(-1).args
    assert.deepEqual(structuredClone(commands), [{ id: 'find', title: '搜索', shortcut: 'Mod+/' }])
    const invoke = () => f.emit('commands.run', { registrationId, id: 'find' })
    invoke()
    if (action === 'dispose') {
      await group.dispose()
    } else if (action === 'auth') {
      f.emit('auth.changed', { status: 'signed_out' })
    } else {
      f.client.dispose()
    }
    invoke()
  }
  assert.equal(count, 3)
})

test('dock.set sends one complete snapshot and dock.clear resets the calling window', async () => {
  const f = fixture()
  const status = { unread: 105, progress: 0, state: 'busy' }
  await f.client.dock.set(status)
  await f.client.dock.clear()
  assert.deepEqual(f.calls.map(({ method, args }) => [method, args]), [['dock.set', status], ['dock.set', {}]])
  f.client.dispose()
  await assert.rejects(f.client.dock.set(status))
})

test('unified access detects legacy hosts and removes observers on account changes', async () => {
  let supported = false
  const f = fixture(async (method) => method === 'runtime.context' ? { capabilities: supported ? ['device.access'] : [] } : {})
  await f.client.runtime.getContext()
  assert.equal((await f.client.capabilities.get('camera')).reason, 'old-host')
  assert.equal(f.calls.length, 1)
  supported = true
  await f.client.runtime.getContext()
  let changes = 0
  f.client.permissions.onChange(() => changes++)
  await f.client.permissions.request('notifications.post')
  assert.deepEqual(f.calls.at(-1).args, { action: 'request', capability: 'notifications.post' })
  f.emit('device.permissions.changed', {})
  f.emit('auth.changed', { status: 'signed_out' })
  f.emit('device.permissions.changed', {})
  assert.equal(changes, 1)
  f.client.dispose()
})

test('settings send only labels and route callbacks to a live registration until disposal or revocation', async () => {
  const f = fixture()
  let count = 0
  const entries = [{ id: 'reminders', title: '提醒设置', open: () => count++ }]
  const group = await f.client.settings.register(entries)
  const { method, args } = f.calls[0]
  assert.equal(method, 'settings.register')
  assert.deepEqual(args.entries, [{ id: 'reminders', title: '提醒设置' }])
  const target = { registrationId: args.registrationId, id: 'reminders' }
  f.emit('settings.open', target)
  await group.dispose()
  await group.dispose()
  f.emit('settings.open', target)
  assert.equal(f.calls.length, 2)
  assert.equal(f.calls[1].method, 'settings.unregister')
  for (const event of ['settings.cleared', 'auth.changed', 'runtime.closed']) {
    await f.client.settings.register(entries)
    const registrationId = f.calls.at(-1).args.registrationId
    f.emit(event, {})
    f.emit('settings.open', { registrationId, id: 'reminders' })
  }
  assert.equal(count, 1)
})

test('restore points carry only window-local navigation hints and support opt-out', async () => {
  const f = fixture()
  await f.client.navigation.setRestorePoint({ noteId: 'one' }, '笔记')
  await f.client.navigation.setRestorePoint(null)
  assert.deepEqual(f.calls.map(({ method, args }) => [method, args]), [
    ['navigation.setRestorePoint', { params: { noteId: 'one' }, windowTitle: '笔记' }],
    ['navigation.setRestorePoint', { params: null }],
  ])
  f.client.dispose()
})

test('system shares a snapshot, ignores stale replies and detaches only the last state listener', async () => {
  let resolve
  const pending = new Promise((done) => {
    resolve = done
  })
  const f = fixture(() => pending)
  const values = []
  const handler = (value) => values.push(value)
  const subscribe = f.client.system.subscribe
  const stop = subscribe('theme', handler)
  assert.equal(subscribe('theme', handler), stop)
  const stopNetwork = subscribe('network', handler)
  assert.equal(f.calls.length, 1)
  const id = f.calls[0].args.id
  const state = { theme: 'dark', network: 'reachable', lifecycle: 'active', language: 'zh-CN' }
  f.emit('runtime.system', { id, state })
  f.emit('runtime.system', { id, state })
  resolve({ ...state, theme: 'light' })
  await new Promise((done) => setImmediate(done))
  const stopLang = subscribe('language', handler)
  stopLang()
  await Promise.resolve()
  assert.deepEqual(values, ['reachable', 'dark'])
  stop()
  stop()
  assert.equal(f.calls.length, 1)
  stopNetwork()
  assert.deepEqual(f.calls[1].args, { id, enabled: false })
  subscribe('theme', handler)
  f.emit('runtime.system', { id, state })
  f.client.dispose()
  await new Promise((done) => setImmediate(done))
  assert.deepEqual(values, ['reachable', 'dark'])
  assert.throws(() => subscribe('theme', handler), { code: 'APP_CLOSED' })
})

test('account invalidation sends no identity and retires previous permissions and state listeners', () => {
  const f = fixture()
  const seen = []
  const subscribe = f.client.system.subscribe
  assert.throws(() => subscribe('unsupported', () => {}), { code: 'INVALID_ARGUMENTS' })
  for (const field of ['account', 'permissions', 'lifecycle']) {
    subscribe(field, (value) => seen.push([field, value]))
  }
  const id = f.calls[0].args.id
  f.emit('device.permissions.changed', {})
  f.emit('auth.changed', { subject: 'other-account' })
  f.emit('auth.changed', { status: 'signed_in' })
  f.emit('device.permissions.changed', {})
  f.emit('runtime.system', { id, state: { lifecycle: 'active' } })
  assert.deepEqual(seen, [['permissions', 'changed'], ['account', 'changed']])
  f.client.dispose()
})

test('older hosts still report foreground changes without inventing theme values', async () => {
  const f = fixture(async (method) => {
    if (method === 'system.observe') {
      throw new Error('unsupported')
    }
    return { visibility: 'active', network: 'offline' }
  })
  const values = []
  const stop = f.client.system.subscribe('lifecycle', (value) => values.push(value))
  f.client.system.subscribe('theme', (value) => values.push(value))
  await new Promise((done) => setImmediate(done))
  f.emit('runtime.state', { visibility: 'inactive' })
  stop()
  f.emit('runtime.state', { visibility: 'background' })
  assert.deepEqual(values, ['active', 'inactive'])
  f.client.dispose()
})

test('database handles only receive changes for the opened name and expire on identity changes', async () => {
  const { client, calls, emit } = fixture()
  const db = await client.database.open('notes', { version: 2 })
  const revisions = []
  const off = db.onChange((change) => revisions.push(change.revision))
  emit('database.changed', { name: 'other', revision: 1 })
  emit('database.changed', { name: 'notes', revision: 2 })
  off()
  emit('database.changed', { name: 'notes', revision: 3 })
  assert.deepEqual(revisions, [2])
  await db.collection('items').insert({ id: 'n', title: 'A' })
  assert.equal(calls[1].method, 'database.request')
  assert.equal(calls[1].args.version, 2)
  assert.equal(calls[1].args.writes[0].document.title, 'A')
  emit('auth.changed', { status: 'signed_out', subject: null })
  await assert.rejects(db.info(), { code: 'SESSION_CHANGED' })
  assert.equal(calls.length, 2)
  client.dispose()
})

test('offline sync registration uses the database handle and expires on account change', async () => {
  const { client, calls, emit } = fixture()
  const db = await client.database.open('notes')
  const sync = await db.sync.register({ collection: 'items' })
  assert.deepEqual(calls[1].args, { name: 'notes', version: 1, collection: 'items', op: 'register', policy: 'manual' })
  await sync.resolve('conflict-key', 'remote')
  assert.equal(calls[2].method, 'database.sync')
  emit('auth.changed', { status: 'signed_out', subject: null })
  await assert.rejects(sync.retry(), { code: 'SESSION_CHANGED' })
  assert.equal(calls.length, 3)
  client.dispose()
})

test('shared operations require the once-only method, independent requests stay distinct', async () => {
  const f = fixture(async () => 'job')
  const options = { operationId: 'invoice:123' }
  const file = new File(['demo'], 'test.txt')
  await f.client.tasks.upload(file, options)
  await f.client.tasks.download('id', 'test.txt', options)
  await f.client.tasks.start('process', {}, options)
  await f.client.tasks.upload(file)
  assert.deepEqual(f.calls.map((x) => x.method), ['tasks.submitOnce', 'tasks.submitOnce', 'tasks.submitOnce', 'tasks.upload'])
  assert.deepEqual(f.calls.slice(0, 3).map((x) => x.args.kind), ['upload', 'download', 'processing'])
  assert.ok(f.calls.slice(0, 3).every((x) => x.args.operationId === options.operationId))
  assert.equal(f.calls[0].args.file, file)
})

test('database commit keeps content and index together and retires payload handles on account change', async () => {
  const { client, calls, emit } = fixture(async (_, args) => args.op === 'payload' ? 'test' : null)
  const db = await client.database.open('media')
  const writes = [{ action: 'put', collection: 'docs', document: { id: 'v1' } }]
  const payloads = [{ id: 'v1', data: 'test' }, { id: 'v0', data: null }]
  await db.commit(writes, payloads, 12)
  assert.equal(calls[1].method, 'database.request')
  assert.deepEqual(calls[1].args, { op: 'commit', name: 'media', version: 1, writes, payloads, expectedRevision: 12 })
  assert.equal(await db.payload('v1'), 'test')
  assert.deepEqual(calls[2].args, { op: 'payload', name: 'media', version: 1, id: 'v1' })
  emit('auth.changed', { status: 'signed_out', subject: null })
  await assert.rejects(db.payload('v1'), { code: 'SESSION_CHANGED' })
  await assert.rejects(db.commit(writes, payloads), { code: 'SESSION_CHANGED' })
  assert.equal(calls.length, 3)
  client.dispose()
})

test('online context verification is explicit and does not change the initial offline handshake', async () => {
  const { client, calls } = fixture()
  await client.runtime.getContext()
  await client.runtime.getContext({ online: true })
  assert.deepEqual(calls.map(({ method, args }) => [method, args]), [['runtime.context', {}], ['runtime.context', { online: true }]])
  client.dispose()
})
