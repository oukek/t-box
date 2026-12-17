import assert from 'node:assert/strict'
import { test } from 'node:test'
import { connectAppClient } from '../dist/index.js'

const context = {
  sdkVersion: 1,
  appId: 'fixture',
  releaseId: 'fixture-1',
  generation: 1,
  subject: 'scoped-subject',
  params: {},
  runtime: 'web',
  platform: 'web',
  permissions: ['storage'],
  capabilities: [
    'runtime.context',
    'auth.session',
    'api.invoke',
    'storage.get',
    'storage.set',
    'storage.remove',
  ],
}
function host(handler, sdkContext = context, referrer = 'https://host.example/app') {
  const handlers = new Set()
  const parent = {}
  globalThis.window = {
    parent,
    addEventListener(type, callback) {
      if (type === 'message') {
        handlers.add(callback)
      }
    },
    removeEventListener(type, callback) {
      handlers.delete(callback)
    },
  }
  globalThis.location = { hash: '#tbox-host=https%3A%2F%2Fhost.example', origin: 'https://app.example' }
  globalThis.document = { referrer }
  const channel = new MessageChannel()
  const messages = []
  channel.port1.onmessage = async ({ data }) => {
    messages.push(data)
    if (data.type !== 'request') {
      return
    }
    if (data.method === 'runtime.context') {
      channel.port1.postMessage({
        type: 'response',
        id: data.id,
        ok: true,
        data: sdkContext,
      })
    } else {
      await handler?.(data, channel.port1)
    }
  }
  return {
    messages,
    prepareUpdate(id) {
      channel.port1.postMessage({ type: 'prepareSystemUpdate', id })
    },
    async connect(tools = {}, layout = {}) {
      const promise = connectAppClient(tools)
      // Same data from a sibling or a different origin cannot take ownership of the channel.
      for (const accept of handlers) {
        accept({
          source: {},
          origin: 'https://host.example',
          data: { type: 'tbox.connect', protocol: 1, nonce: 'nonce' },
          ports: [channel.port2],
        })
        accept({
          source: parent,
          origin: 'https://attacker.example',
          data: { type: 'tbox.connect', protocol: 1, nonce: 'nonce' },
          ports: [channel.port2],
        })
      }
      assert.equal(handlers.size, 1)
      for (const accept of handlers) {
        accept({
          source: parent,
          origin: 'https://host.example',
          data: {
            type: 'tbox.connect',
            protocol: 1,
            nonce: 'nonce',
            context: sdkContext,
            ...layout,
          },
          ports: [channel.port2],
        })
      }
      const result = await promise
      assert.equal(handlers.size, 0)
      return result
    },
    send(event) {
      channel.port1.postMessage(event)
    },
    close() {
      channel.port1.close()
      channel.port2.close()
      delete globalThis.window
      delete globalThis.document
      delete globalThis.location
    },
  }
}
test('web client shares facade and preserves structured errors and explicit write keys', async () => {
  const h = host(async (request, port) =>
    port.postMessage({
      type: 'response',
      id: request.id,
      ok: false,
      failure: { code: 'APP_PERMISSION_DENIED', message: '拒绝', status: 403 },
    }),
  )
  let connection
  try {
    connection = await h.connect()
    assert.equal(connection.context.subject, context.subject)
    assert.equal('token' in connection.context, false)
    await assert.rejects(
      connection.client.api.invoke('echo', {}, { idempotencyKey: 'retry-key' }),
      (e) => e.code === 'APP_PERMISSION_DENIED' && e.status === 403,
    )
    assert.equal(
      h.messages.find((m) => m.method === 'api.invoke').options.idempotencyKey,
      'retry-key',
    )
  } finally {
    connection?.client.dispose()
    h.close()
  }
})
test('host closure immediately rejects pending requests instead of waiting for timeout', async () => {
  const h = host()
  let connection
  try {
    connection = await h.connect()
    const pending = connection.client.api.invoke('slow', {})
    h.send({
      type: 'event',
      name: 'runtime.closed',
      data: { code: 'APP_RUNTIME_EXPIRED', message: '已卸载' },
    })
    await assert.rejects(pending, (e) => e.code === 'APP_RUNTIME_EXPIRED')
  } finally {
    connection?.client.dispose()
    h.close()
  }
})
test('unsupported SDK version closes handshake resources', async () => {
  const h = host(undefined, { ...context, sdkVersion: 999 })
  try {
    await assert.rejects(h.connect(), (e) => e.code === 'PROTOCOL_MISMATCH')
  } finally {
    h.close()
  }
})
test('frontend tools keep their registration protocol alongside SDK calls', async () => {
  const h = host()
  let connection
  try {
    connection = await h.connect({ fill: (args) => ({ value: args.value }) })
    connection.ready()
    h.send({
      type: 'request',
      id: 'tool-1',
      method: 'fill',
      args: { value: 42 },
    })
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.deepEqual(h.messages.find((m) => m.type === 'ready').tools, [
      'fill',
    ])
    assert.deepEqual(h.messages.find((m) => m.id === 'tool-1').data, {
      value: 42,
    })
  } finally {
    connection?.client.dispose()
    h.close()
  }
})

test('file requests and app invocations have separate bounded budgets', async () => {
  const f = host(async (data, port) => {
    port.postMessage({ type: 'response', id: data.id, ok: true, data: { accepted: true } })
  })
  const connected = await f.connect()
  try {
    assert.deepEqual(await connected.client.api.request('/ledgers/book/attachment-resources', {
      method: 'POST',
      body: { base64: 'a'.repeat(100_000) },
    }), { accepted: true })
    assert.deepEqual(await connected.client.api.invoke('project_save', { frames: Array.from({ length: 1000 }, (_, id) => ({ id, caption: 'a'.repeat(200) })) }), { accepted: true })
    await assert.rejects(connected.client.api.invoke('project_save', { padding: 'a'.repeat(1024 * 1024) }), /过大/)
    await assert.rejects(connected.client.api.request('/ledgers/book/attachment-resources', {
      method: 'POST',
      body: { base64: 'a'.repeat(15 * 1024 * 1024) },
    }), /过大/)
  } finally {
    connected.client.dispose()
    f.close()
  }
})

test('iframe self reload preserves its original host origin while foreign referrers are rejected', async () => {
  const reloaded = host(undefined, context, 'https://app.example/')
  try {
    const connection = await reloaded.connect()
    assert.equal(connection.context.subject, context.subject)
    connection.client.dispose()
  } finally {
    reloaded.close()
  }
  const foreign = host(undefined, context, 'https://foreign.example/')
  try {
    await assert.rejects(connectAppClient(), /来源无效/)
  } finally {
    foreign.close()
  }
})

test('navigation ownership is an explicit optional ready declaration; legacy apps keep their host header', async () => {
  for (const ownsHeader of [false, true]) {
    const h = host(undefined, { ...context, supportsAppNavigation: true })
    let connection
    try {
      connection = await h.connect()
      if (ownsHeader) {
        connection.ready({ appNavigation: true, persistentNavigation: true })
      } else {
        connection.ready()
      }
      for (let i = 0; i < 50 && !h.messages.some((message) => message.type === 'ready'); i++) {
        await new Promise((resolve) => setTimeout(resolve, 1))
      }
      const ready = h.messages.find((message) => message.type === 'ready')
      assert.ok(ready)
      assert.equal(ready.appNavigation, ownsHeader ? true : undefined)
      assert.equal(ready.persistentNavigation, ownsHeader ? true : undefined)
      assert.equal(ready.nonce, 'nonce')
    } finally {
      connection?.client.dispose()
      h.close()
    }
  }
})

test('system update waits for the app to save; a rejected or cancelled save keeps the user in the app', async () => {
  for (const result of ['saved', 'rejected', 'cancelled']) {
    const h = host()
    let connection
    try {
      window.dispatchEvent = () => result !== 'cancelled'
      connection = await h.connect()
      let finish
      let startedSaving
      const saving = new Promise((resolve) => {
        startedSaving = resolve
      })
      connection.ready({ beforeSystemUpdate: () => new Promise((resolve, reject) => {
        startedSaving()
        finish = () => result === 'rejected' ? reject(new Error('save failed')) : resolve(true)
      }) })
      h.prepareUpdate('update-test')
      await saving
      assert.equal(h.messages.some((m) => m.id === 'update-test'), false)
      finish()
      for (let i = 0; i < 100 && !h.messages.some((m) => m.id === 'update-test'); i++) {
        await new Promise((resolve) => setTimeout(resolve, 1))
      }
      assert.equal(h.messages.find((m) => m.id === 'update-test')?.data, result === 'saved')
    } finally {
      connection?.client.dispose()
      h.close()
    }
  }
})

test('only a host that consumed the top inset suppresses it in the app viewport', async () => {
  for (const layout of [{}, { hostHandlesTopInset: false }, { hostHandlesTopInset: true }]) {
    const h = host()
    const properties = new Map()
    document.documentElement = { style: { setProperty: (key, value) => properties.set(key, value) } }
    try {
      const connection = await h.connect({}, layout)
      assert.equal(properties.get('--tbox-content-safe-top'), layout.hostHandlesTopInset ? '0px' : undefined)
      connection.client.dispose()
    } finally {
      h.close()
    }
  }
})

test('layout subscribers receive the initial snapshot, rotations and no updates after unsubscribe', async () => {
  const h = host()
  const properties = new Map()
  document.documentElement = { style: { setProperty: (key, value) => properties.set(key, value) } }
  const portrait = { safeArea: { top: 62, left: 0, right: 0, bottom: 34 }, contentSafeArea: { top: 0, left: 0, right: 0, bottom: 34 } }
  const landscape = { safeArea: { top: 0, left: 62, right: 62, bottom: 21 }, contentSafeArea: { top: 0, left: 62, right: 62, bottom: 21 } }
  const connection = await h.connect({}, { layout: portrait, hostHandlesTopInset: true })
  try {
    const { layout } = connection.client
    const seen = []
    const stop = layout.subscribe((value) => seen.push(value))
    assert.deepEqual(seen, [portrait])
    assert.ok(Object.isFrozen(layout.getSnapshot().safeArea))
    const publish = async (value) => {
      h.send({ type: 'event', name: 'runtime.layout', data: value })
      // A subsequent request round-trip drains prior messages on this channel.
      await connection.client.runtime.getContext()
    }
    await publish(landscape)
    assert.deepEqual(seen, [portrait, landscape])
    assert.equal(properties.get('--tbox-safe-left'), '62px')
    stop()
    await publish(portrait)
    assert.deepEqual(seen, [portrait, landscape])
    assert.deepEqual(layout.getSnapshot(), portrait)
    assert.equal(properties.get('--tbox-content-safe-top'), '0px')
  } finally {
    connection.client.dispose()
    h.close()
  }
})

test('native local selection is separate from upload and cancellation reaches the host', async () => {
  const h = host((request, port) => {
    if (request.id && request.args.accept === '.txt') {
      port.postMessage({ id: request.id, type: 'response', ok: true, data: [] })
    }
  })
  const connection = await h.connect({}, { nativeFilePicker: true })
  try {
    assert.deepEqual(await connection.client.files.selectLocal({ source: 'files', accept: '.txt' }), [])
    const controller = new AbortController()
    const pending = connection.client.files.selectLocal({ source: 'photos' }, { signal: controller.signal })
    controller.abort()
    await assert.rejects(pending, { code: 'REQUEST_CANCELLED' })
    await connection.client.runtime.getContext()
    const pick = h.messages.find((m) => m.method === 'files.selectLocal' && m.args.source === 'photos')
    assert.ok(h.messages.some((m) => m.type === 'cancelLocalPick' && m.id === pick.id))
    assert.ok(!h.messages.some((m) => m.method?.includes('upload')))
  } finally {
    connection.client.dispose()
    h.close()
  }
})

test('a browser-local picker follows the foreground window and cleans up on activation change', async () => {
  const fixture = host()
  const connection = await fixture.connect({}, { windowActive: false })
  let openPicker
  const opened = new Promise((resolve) => {
    openPicker = resolve
  })
  let removed = false
  const input = {
    showPicker: openPicker,
    remove() {
      removed = true
    },
  }
  globalThis.document.createElement = () => input
  globalThis.document.body = { append() {} }
  try {
    await assert.rejects(connection.client.files.selectLocal(), { code: 'NAVIGATION_DENIED' })
    fixture.send({ type: 'windowActive', active: true })
    await connection.client.runtime.getContext()
    const pending = connection.client.files.selectLocal({ sources: ['files'] })
    await opened
    fixture.send({ type: 'windowActive', active: false })
    await assert.rejects(pending, { code: 'REQUEST_CANCELLED' })
    assert.equal(removed, true)
  } finally {
    connection.client.dispose()
    fixture.close()
  }
})

test('keyboard routing skips editing, IME, repeats, dialogs, conflicts and disposed registrations', async () => {
  const h = host((request, port) => port.postMessage({
    type: 'response',
    id: request.id,
    ok: true,
    data: request.method === 'commands.register' ? [{ id: 'reserved', reason: 'reserved' }] : null,
  }))
  const keyboard = new EventTarget()
  const listen = window.addEventListener
  const remove = window.removeEventListener
  window.addEventListener = (type, fn) => type === 'keydown' ? keyboard.addEventListener(type, fn) : listen(type, fn)
  window.removeEventListener = (type, fn) => type === 'keydown' ? keyboard.removeEventListener(type, fn) : remove(type, fn)
  globalThis.HTMLElement = class {
    matches() {
      return true
    }
  }
  let modal = false
  document.querySelector = () => modal
  function press(key, values = {}) {
    const event = Object.assign(new Event('keydown', { cancelable: true }), { key, ctrlKey: true, metaKey: false, ...values })
    return !keyboard.dispatchEvent(event)
  }
  const { client } = await h.connect()
  try {
    const group = await client.commands.register([
      { id: 'new', title: '新建', shortcut: 'Mod+Enter', run() {} },
      { id: 'save', title: '保存', shortcut: 'Mod+S', run() {} },
      { id: 'reserved', title: '冲突', shortcut: 'Mod+W', run() {} },
    ])
    const editing = { composedPath: () => [new HTMLElement()] }
    assert.equal(press('Enter', editing), false)
    assert.equal(press('s', editing), true)
    assert.equal(press('Enter', { isComposing: true }), false)
    assert.equal(press('Enter', { repeat: true }), false)
    assert.equal(press('w'), false)
    assert.equal(press('Enter'), true)
    modal = true
    assert.equal(press('Enter'), false)
    modal = false
    await group.dispose()
    assert.equal(press('Enter'), false)
    assert.equal(press('k'), true)
    client.dispose()
    assert.equal(press('k'), false)
  } finally {
    client.dispose()
    delete globalThis.HTMLElement
    h.close()
  }
})

test('cooperation preserves binary data, scopes unregister and cancels only the pending chooser', async () => {
  const h = host((request, port) => {
    if (request.method !== 'cooperation.openWith') {
      port.postMessage({ id: request.id, type: 'response', ok: true })
    }
  })
  const { client } = await h.connect()
  try {
    const rules = { fileTypes: ['.pdf'], linkHosts: ['example.test'], actions: ['review'] }
    const unregister = await client.cooperation.register(rules)
    await unregister()
    const registration = h.messages.find((m) => m.method === 'cooperation.register')
    assert.deepEqual(registration.args.receivers, rules)
    assert.deepEqual(h.messages.find((m) => m.method === 'cooperation.unregister').args, { registrationId: registration.args.registrationId })
    const controller = new AbortController()
    const pending = client.cooperation.openWith({ file: new File(['selected'], 'a.pdf') }, { signal: controller.signal })
    controller.abort()
    await assert.rejects(pending, { code: 'REQUEST_CANCELLED' })
    await client.runtime.getContext()
    const request = h.messages.find((m) => m.method === 'cooperation.openWith')
    assert.equal(await request.args.file.text(), 'selected')
    assert.ok(h.messages.some((m) => m.type === 'cancelRequest' && m.id === request.id))
  } finally {
    client.dispose()
    h.close()
  }
})

test('sleep preserves the bridge and refuses release on a dialog or unsaved interaction', async () => {
  const fixture = host()
  const connection = await fixture.connect()
  const states = []
  const handlers = new Map()
  window.addEventListener = (name, handler) => handlers.set(name, handler)
  window.removeEventListener = (name) => handlers.delete(name)
  let modal = null
  document.querySelector = () => modal
  connection.ready({ resources: { releaseWhilePristine: true, onSleepChange: (state) => states.push(state) } })
  async function probe(id) {
    fixture.send({ type: 'canRelease', id })
    // An SDK request used as a barrier would itself veto eviction.
    for (let i = 0; i < 100; i++) {
      const reply = fixture.messages.find((message) => message.type === 'response' && message.id === id)
      if (reply) {
        return reply.data
      }
      await new Promise((resolve) => setTimeout(resolve, 1))
    }
    assert.fail('missing release response')
  }
  try {
    assert.equal(await probe('visible'), false)
    fixture.send({ type: 'sleep', sleeping: true })
    fixture.send({ type: 'sleep', sleeping: true })
    assert.equal(await probe('clean'), true)
    modal = {}
    assert.equal(await probe('dialog'), false)
    modal = null
    fixture.send({ type: 'sleep', sleeping: false })
    await connection.client.runtime.getContext()
    handlers.get('input')()
    fixture.send({ type: 'sleep', sleeping: true })
    assert.equal(await probe('edited'), false)
    assert.deepEqual(states, [true, false, true])
  } finally {
    connection.client.dispose()
    fixture.close()
  }
  assert.equal(handlers.size, 0)
})

test('negotiated heartbeat remains independent of tools and pending calls', async () => {
  const fixture = host()
  const connection = await fixture.connect()
  try {
    connection.ready()
    fixture.send({ type: 'probe', id: '7' })
    await connection.client.runtime.getContext()
    assert.equal(fixture.messages.find((m) => m.type === 'ready')?.heartbeat, true)
    assert.deepEqual(fixture.messages.find((m) => m.type === 'alive'), { type: 'alive', id: '7' })
  } finally {
    connection.client.dispose()
    fixture.close()
  }
})
