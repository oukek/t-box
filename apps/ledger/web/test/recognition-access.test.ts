import type { ApplicationBridgeEvent, ApplicationContext, HostMethod } from '@t-box/app-contracts'
import type { RequestOptions } from '@t-box/app-sdk'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createAppClient } from '@t-box/app-sdk'
import { effectScope, ref } from 'vue'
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
  configureRuntime(sdk, { platform: 'ios', params: {} } as ApplicationContext)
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
