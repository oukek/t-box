import type { ApplicationBridgeEvent, ApplicationContext, HostMethod } from '@t-box/app-contracts'
import type { RequestOptions } from '@t-box/app-sdk'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createAppClient } from '@t-box/app-sdk'
import { effectScope, ref } from 'vue'
import { manualDraft } from '../src/bills/billDrafts'
import { useBillRecognition } from '../src/bills/useBillRecognition'
import { useRecognitionAccess } from '../src/bills/useRecognitionAccess'
import { configureRuntime, identity } from '../src/runtime'

test('recognition eligibility is silent and scoped to the active session, book and network', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const probes: { path: string, signal: AbortSignal, timeoutMs: number, reply: (value: boolean) => void }[] = []
  let emit!: (event: ApplicationBridgeEvent) => void
  const sdk = createAppClient({
    listen(fn) {
      emit = fn
      return () => {}
    },
    close() {},
    call<T>(method: HostMethod, args: unknown, options?: RequestOptions) {
      if (method === 'workspace.state') {
        return Promise.resolve({ visibility: 'active', network: 'reachable' } as T)
      }
      assert.equal(method, 'api.request')
      const { path } = args as { path: string }
      return new Promise<T>((resolve) => {
        probes.push({ path, signal: options!.signal!, timeoutMs: options!.timeoutMs!, reply: (available) => resolve({ data: { available } } as T) })
      })
    },
  })
  configureRuntime(sdk, { platform: 'web', params: {} } as ApplicationContext)
  identity.user = { id: 'owner', username: 'owner', nickname: 'owner' }
  const book = ref('first')
  const write = ref(false)
  const scope = effectScope()
  t.after(() => {
    scope.stop()
    sdk.dispose()
    identity.user = null
  })
  const { recognitionAvailable: enabled, refreshRecognitionAccess } = scope.run(() => useRecognitionAccess(() => book.value, () => write.value))!
  const state = (network: string, visibility = 'active') => emit({ type: 'event', name: 'runtime.state', data: { network, visibility } })
  const latest = () => probes.at(-1)!
  const reply = async (available: boolean) => {
    latest().reply(available)
    await setImmediate()
    assert.equal(enabled.value, available)
  }
  assert.equal(probes.length, 0)
  write.value = true
  const first = latest()
  assert.equal(first.path, '/ledgers/first/recognition-availability')
  assert.equal(first.timeoutMs, 8000)
  book.value = 'second'
  assert.equal(first.signal.aborted, true)
  assert.equal(latest().path, '/ledgers/second/recognition-availability')
  await reply(false)
  first.reply(true)
  await setImmediate()
  assert.equal(enabled.value, false)

  t.mock.timers.tick(30000)
  await reply(true)
  void refreshRecognitionAccess()
  await reply(false)
  state('offline')
  assert.equal(await refreshRecognitionAccess(), false)
  state('reachable')
  await reply(true)
  state('reachable', 'inactive')
  const count = probes.length
  t.mock.timers.tick(60000)
  assert.equal(probes.length, count)
  state('reachable')
  t.mock.timers.tick(8000)
  await setImmediate()
  assert.equal(latest().signal.aborted, true)
  assert.equal(enabled.value, false)

  void refreshRecognitionAccess()
  await reply(true)
  emit({ type: 'event', name: 'auth.changed', data: { status: 'signed_out' } })
  assert.equal(enabled.value, false)
  emit({ type: 'event', name: 'auth.changed', data: { status: 'signed_in', subject: 'other' } })
  await reply(true)
  emit({ type: 'event', name: 'device.permissions.changed', data: {} })
  assert.equal(enabled.value, false)
  await reply(false)
  void refreshRecognitionAccess()
  write.value = false
  assert.equal(latest().signal.aborted, true)
  write.value = true
  await reply(true)
  sdk.dispose()
  assert.equal(enabled.value, false)
  const total = probes.length
  t.mock.timers.tick(60000)
  assert.equal(probes.length, total)
})

test('native iPhone and iPad never probe or expose recognition', async () => {
  let requests = 0
  const sdk = createAppClient({
    listen: () => () => {},
    close() {},
    async call<T>(method: HostMethod) {
      if (method === 'api.request') {
        requests++
      }
      return { data: { available: true } } as T
    },
  })
  configureRuntime(sdk, { platform: 'ios', params: {} } as ApplicationContext)
  identity.user = { id: 'owner', username: 'owner', nickname: 'owner' }
  const scope = effectScope()
  const access = scope.run(() => useRecognitionAccess(() => 'book', () => true))!
  assert.equal(await access.refreshRecognitionAccess(), false)
  assert.equal(access.recognitionAvailable.value, false)
  assert.equal(requests, 0)
  scope.stop()
  sdk.dispose()
  identity.user = null
})

test('only a fresh editor defaults to recognition, and late availability respects manual entry', async (t) => {
  let available = true
  const recognitionRequests: unknown[] = []
  const sdk = createAppClient({
    listen: () => () => {},
    close() {},
    async call<T>(method: HostMethod, args: unknown) {
      if (method === 'workspace.state') {
        return { visibility: 'active', network: 'reachable' } as T
      }
      const request = args as { path: string, body: unknown }
      if (method === 'api.request' && request.path.endsWith('/bills/recognize')) {
        recognitionRequests.push(request.body)
        return { data: { drafts: [{ note: '水果' }, { note: '甜品' }] } } as T
      }
      return { data: { available } } as T
    },
  })
  configureRuntime(sdk, { platform: 'web', params: {} } as ApplicationContext)
  identity.user = { id: 'owner', username: 'owner', nickname: 'owner' }
  const scope = effectScope()
  t.after(() => {
    scope.stop()
    sdk.dispose()
    identity.user = null
  })
  const editorOpen = ref(false)
  const editingId = ref<string | null>(null)
  const draft = ref(manualDraft())
  const notesBeforeRecognition: string[] = []
  const editor = {
    draft,
    drafts: ref([draft.value]),
    editorOpen,
    editingId,
    saving: ref(false),
    formError: ref(''),
    applyRecognition() {
      notesBeforeRecognition.push(draft.value.note)
    },
    setBillType(type: 'expense' | 'income') {
      draft.value.type = type
    },
    openEditor() {
      editingId.value = null
      editorOpen.value = true
    },
  }
  const entry = scope.run(() => useBillRecognition({ ledgerId: 'book', canWrite: true }, editor as unknown as Parameters<typeof useBillRecognition>[1]))!
  editorOpen.value = true
  await setImmediate()
  assert.equal(entry.entryType.value, 'smart')
  entry.description.value = '买水果17元，卖甜品40元'
  entry.selectMode('income')
  draft.value.amount = '12+5'
  entry.selectMode('smart')
  assert.equal(draft.value.amount, '12+5')
  assert.equal(entry.description.value, '买水果17元，卖甜品40元')
  editorOpen.value = false
  assert.equal(entry.description.value, '')
  editingId.value = 'existing'
  editorOpen.value = true
  await setImmediate()
  assert.equal(entry.canRecognize.value, false)
  assert.equal(entry.entryType.value, 'income')
  editorOpen.value = false
  entry.selectImage(new File(['file'], 'receipt.png', { type: 'image/png' }))
  assert.equal(entry.smart.value, true)
  assert.ok(entry.image.value)
  editorOpen.value = false
  assert.equal(entry.image.value, undefined)
  available = false
  editorOpen.value = true
  await setImmediate()
  assert.equal(entry.canRecognize.value, false)
  editorOpen.value = false
  available = true
  editorOpen.value = true
  entry.keepManual()
  await setImmediate()
  assert.equal(entry.canRecognize.value, true)
  assert.equal(entry.smart.value, false)

  const mixed = '昨天买了水果 17 元，卖了甜品 40 元'
  for (const manualNote of ['', '我的备注']) {
    editorOpen.value = false
    editorOpen.value = true
    entry.prefillQuickEntry(mixed)
    await setImmediate()
    assert.equal(entry.smart.value, true)
    assert.equal(entry.description.value, mixed)
    assert.equal(draft.value.amount, '')
    assert.equal(draft.value.note, mixed)
    assert.equal(recognitionRequests.length, manualNote ? 1 : 0)
    if (manualNote) {
      draft.value.note = manualNote
    }
    await entry.submitEditor()
    assert.deepEqual(recognitionRequests.at(-1), { text: mixed })
  }
  assert.equal(recognitionRequests.length, 2)
  assert.deepEqual(notesBeforeRecognition, ['', '我的备注'])
})
