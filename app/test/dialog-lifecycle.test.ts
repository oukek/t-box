import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'

test('dialog lifecycle handles initially open async views, delayed refs, reopening and nested scroll locks', async () => {
  const dom = new JSDOM('<body style="overflow:auto"><button id="trigger">更新</button><main></main></body>')
  const keys = ['window', 'document', 'HTMLElement', 'SVGElement', 'Element', 'Node'] as const
  const previous = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  for (const key of keys) {
    Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] })
  }
  const closeEvents: HTMLDialogElement[] = []
  const openers = new WeakMap<HTMLDialogElement, Element | null>()
  let openings = 0
  dom.window.HTMLElement.prototype.getClientRects = () => [{ } as DOMRect] as unknown as DOMRectList
  dom.window.HTMLDialogElement.prototype.showModal = function () {
    assert.equal(this.isConnected, true, 'native modal must not open before its element mounts')
    assert.equal(this.open, false)
    openings++
    openers.set(this, dom.window.document.activeElement)
    this.open = true
    if (this.inert) {
      ;(dom.window.document.activeElement as HTMLElement | null)?.blur()
    } else {
      this.querySelector<HTMLElement>('input, button')?.focus()
    }
  }
  dom.window.HTMLDialogElement.prototype.close = function () {
    if (this.open) {
      this.open = false
      ;(openers.get(this) as HTMLElement | null)?.focus()
      closeEvents.push(this)
    }
  }
  const flushCloses = () => {
    for (const dialog of closeEvents.splice(0)) {
      dialog.dispatchEvent(new dom.window.Event('close'))
    }
  }
  const { createApp, defineAsyncComponent, defineComponent, h, nextTick, ref } = await import('vue')
  const { useDialog } = await import('@t-box/ui-kit/useDialog')
  const { focusFirstDialogTextField } = await import('@t-box/ui-kit/dialogFocus')
  const open = ref(true)
  const attached = ref(false)
  const nested = ref(false)
  let opened = 0
  let restored = 0
  const Content = defineComponent({
    setup() {
      const first = useDialog(() => open.value, { opened: () => opened++, closed: () => restored++ })
      const second = useDialog(() => nested.value)
      return () => h('section', [
        attached.value ? h('dialog', { 'ref': first.dialog, 'aria-label': '应用详情', 'onClose': first.closed }, [h('input'), h('button', '打开选择器')]) : null,
        h('dialog', { ref: second.dialog, onClose: second.closed }, h('button', '确定')),
      ])
    },
  })
  let resolveComponent: ((component: typeof Content) => void) | undefined
  const AsyncContent = defineAsyncComponent(() => new Promise<typeof Content>((resolve) => {
    resolveComponent = resolve
  }))
  const app = createApp({ render: () => h(AsyncContent) })
  try {
    const trigger = dom.window.document.querySelector<HTMLButtonElement>('#trigger')!
    trigger.focus()
    app.mount(dom.window.document.querySelector('main')!)
    resolveComponent!(Content)
    // Resolve the async component first; its dialog ref arrives in a later render.
    for (let index = 0; index < 6; index++) {
      await Promise.resolve()
      await nextTick()
    }
    assert.equal(dom.window.document.querySelector('dialog[open]'), null)
    attached.value = true
    await nextTick()
    const first = dom.window.document.querySelector<HTMLDialogElement>('dialog[aria-label="应用详情"]')!
    assert.equal(first.open, true, 'initial true must open when the delayed template ref arrives')
    assert.equal(opened, 1)
    assert.equal(dom.window.document.activeElement, dom.window.document.body, 'opening must not focus a button or modal surface')
    assert.equal(Boolean(first.inert), false, 'the open modal must remain interactive')
    const field = first.querySelector('input')!
    const validity = dom.window.document.createElement('input')
    validity.setAttribute('aria-hidden', 'true')
    validity.setAttribute('tabindex', '-1')
    first.prepend(validity)
    focusFirstDialogTextField(first)
    assert.equal(dom.window.document.activeElement, field, 'form focus must skip hidden select validity inputs')
    field.focus()
    assert.equal(dom.window.document.activeElement, field, 'explicit user focus still works')
    assert.equal(dom.window.document.body.style.overflow, 'hidden')
    attached.value = true
    await nextTick()
    assert.equal(openings, 1, 'repeat updates must not close or reopen an already open modal')
    open.value = false
    await nextTick()
    assert.equal(first.open, false)
    assert.equal(dom.window.document.activeElement, dom.window.document.body, 'closing must not restore the trigger')
    open.value = true
    await nextTick()
    flushCloses()
    assert.equal(first.open, true)
    assert.equal(restored, 0, 'a delayed close event cannot unlock the newly opened modal')
    assert.equal(dom.window.document.body.style.overflow, 'hidden')
    field.focus()
    nested.value = true
    await nextTick()
    assert.equal(dom.window.document.activeElement, dom.window.document.body, 'nested opening must not focus its button')
    nested.value = false
    await nextTick()
    flushCloses()
    assert.equal(dom.window.document.activeElement, field, 'nested close may restore the text input')
    first.querySelector('button')!.focus()
    nested.value = true
    await nextTick()
    assert.equal(dom.window.document.activeElement, dom.window.document.body, 'button-triggered nested opening must not select a control')
    nested.value = false
    await nextTick()
    flushCloses()
    assert.equal(dom.window.document.activeElement, dom.window.document.body, 'nested return must not focus the parent trigger')
    assert.equal(dom.window.document.body.style.overflow, 'hidden')
    nested.value = true
    await nextTick()
    open.value = false
    await nextTick()
    flushCloses()
    assert.equal(dom.window.document.body.style.overflow, 'hidden', 'closing one dialog must preserve the nested lock')
    nested.value = false
    await nextTick()
    flushCloses()
    assert.equal(dom.window.document.body.style.overflow, 'auto')
    assert.equal(dom.window.document.activeElement, dom.window.document.body)
    open.value = true
    await nextTick()
    app.unmount()
    flushCloses()
    assert.equal(dom.window.document.body.style.overflow, 'auto', 'unmount must release its own lock')
  } finally {
    if (dom.window.document.querySelector('main')?.childNodes.length) {
      app.unmount()
    }
    dom.window.close()
    for (const key of keys) {
      const descriptor = previous.get(key)
      if (descriptor) {
        Object.defineProperty(globalThis, key, descriptor)
      } else {
        Reflect.deleteProperty(globalThis, key)
      }
    }
  }
})

test('XLOS-style dialogs dispatch events, reuse scoped singletons and settle each transition', async () => {
  const { createSSRApp, defineComponent, h } = await import('vue')
  const { renderToString } = await import('vue/server-renderer')
  const { getXlosDialogInstance, provideDialogRequests, useXlosDialog, useXlosWindowDialog } = await import('@t-box/ui-kit/dialogRequests')
  const Dialog = defineComponent(() => () => null)
  const owners: { root?: ReturnType<typeof provideDialogRequests>, window?: ReturnType<typeof provideDialogRequests> } = {}
  let confirmed = 0
  let opened = false
  let reused = false
  const Consumer = defineComponent({
    setup() {
      const windows = useXlosWindowDialog({ Picker: Dialog })
      const picker = windows.getSingle('Picker', { animName: 'slide-right', maskClose: false })
      picker.on('saved', (value: number) => {
        confirmed = value
      })
      void picker.show({ id: 'item' }).then(() => {
        opened = true
      })
      reused = picker === windows.getSingle('Picker')
      const desktop = useXlosDialog({ Picker: Dialog }, { defaultScope: 'desktop' })
      void desktop.get('Picker').show({ message: 'system' })
      return () => null
    },
  })
  const Window = defineComponent({
    setup() {
      owners.window = provideDialogRequests('window')
      return () => h(Consumer)
    },
  })
  await renderToString(createSSRApp({
    setup() {
      owners.root = provideDialogRequests('system')
      return () => h(Window)
    },
  }))
  const picker = owners.window?.requests.value[0]
  const system = owners.root?.requests.value[0]
  assert.ok(picker && system)
  assert.equal(reused, true)
  assert.notEqual(picker.state.uuid, system.state.uuid)
  assert.equal(getXlosDialogInstance(picker.state.uuid), picker)
  assert.deepEqual(picker.state.props, { id: 'item' })
  assert.equal(picker.state.opts.animName, 'slide-right')
  assert.equal(opened, false)
  picker.mount()
  picker.opened()
  await Promise.resolve()
  assert.equal(opened, true)
  picker.emit('saved', 28)
  assert.equal(confirmed, 28)
  picker.beforeClose(() => true)
  await picker.close()
  assert.equal(picker.state.isShowing, true)
  picker.beforeClose(() => false)
  const closed = picker.close()
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(picker.state.isShowing, false)
  assert.equal(owners.window?.requests.value.length, 1)
  picker.finish()
  await closed
  assert.equal(getXlosDialogInstance(picker.state.uuid), undefined)
  assert.equal(owners.window?.requests.value.length, 0)
  assert.equal(owners.root?.requests.value.length, 1)
  owners.root?.cancelAll()
  assert.equal(owners.root?.requests.value.length, 0)
})
