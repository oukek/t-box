import type { ApplicationContext } from '@t-box/app-contracts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Capacitor } from '@capacitor/core'
import { changeDeviceGrant, deviceGrants, loadNativeDevice } from '../src/core/native-runtime/adapter'
import { deviceEnvironment, handleDeviceCall } from '../src/core/native-runtime/host'

const notification = 'notifications.post' as const
const context: ApplicationContext = {
  sdkVersion: 1,
  appId: 'calendar',
  releaseId: 'calendar-test',
  generation: 1,
  subject: 'calendar-user',
  platform: 'web',
  runtime: 'web',
  params: {},
  permissions: ['device.notifications.post'],
  capabilities: ['device.invoke'],
}

test('the iOS adapter resolves the module without awaiting the Capacitor plugin proxy', { timeout: 2000 }, async () => {
  const platform = Capacitor.getPlatform
  const native = Capacitor.isNativePlatform
  const available = Capacitor.isPluginAvailable
  Capacitor.getPlatform = () => 'ios'
  Capacitor.isNativePlatform = () => true
  Capacitor.isPluginAvailable = () => true
  try {
    const { DeviceRuntime } = await loadNativeDevice()
    assert.equal(typeof DeviceRuntime.environment, 'function')
  } finally {
    Capacitor.getPlatform = platform
    Capacitor.isNativePlatform = native
    Capacitor.isPluginAvailable = available
  }
})

test('device status keeps system authorization separate from the app grant', async () => {
  let probes = 0
  const adapter: NonNullable<Parameters<typeof handleDeviceCall>[0]['adapter']> = {
    platform: () => 'macos',
    supported: async () => [notification],
    grants: async () => [notification],
    changeGrant: async () => {},
    invoke: async () => {},
    systemPermission: async () => {
      probes++
      return 'denied'
    },
  }
  const state = (await deviceEnvironment('test:calendar', [notification], adapter)).capabilities.find((item) => item.capability === notification)
  assert.deepEqual(state, { capability: notification, supported: true, declared: true, authorized: true, systemPermission: 'denied' })
  const undeclared = (await deviceEnvironment('test:calendar', [], adapter)).capabilities.find((item) => item.capability === notification)
  assert.equal(undeclared?.systemPermission, undefined)
  assert.equal(undeclared?.authorized, false)
  assert.equal(probes, 1)
})

test('stored consent can be revoked after a capability is removed or stops being supported', async () => {
  let granted = true
  await handleDeviceCall({
    method: 'device.permissions.revoke',
    args: { capabilities: [notification] },
    context: { ...context, permissions: [] },
    owner: 'test',
    name: '日历',
    requestId: 'revoke-legacy',
    signal: new AbortController().signal,
    assertCurrent() {},
    adapter: {
      platform: () => 'macos',
      supported: async () => [],
      grants: async () => granted ? [notification] : [],
      async changeGrant(scope, capabilities, allow) {
        assert.equal(scope, 'test:calendar')
        assert.deepEqual(capabilities, [notification])
        granted = allow
      },
      invoke: async () => {},
    },
  })
  assert.equal(granted, false)
})

test('simultaneous changes preserve unrelated local device grants for the same app', async () => {
  const storage = new Map<string, string>()
  const restore = new Map<string, PropertyDescriptor | undefined>()
  const globals = { window: new EventTarget(), localStorage: { getItem: (key: string) => storage.get(key), setItem: (key: string, value: string) => storage.set(key, value) } }
  for (const [key, value] of Object.entries(globals)) {
    restore.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { value, configurable: true })
  }
  try {
    await Promise.all([
      changeDeviceGrant('test:calendar', [notification], true),
      changeDeviceGrant('test:calendar', ['share.present'], true),
    ])
    await Promise.all([
      changeDeviceGrant('test:calendar', [notification], false),
      changeDeviceGrant('test:calendar', ['phone.dial'], true),
    ])
    await assert.rejects(changeDeviceGrant('test:calendar', [notification], true, () => {
      throw new Error('session changed')
    }), /session changed/)
    assert.deepEqual(await deviceGrants('test:calendar'), ['share.present', 'phone.dial'])
    assert.deepEqual(await deviceGrants('other:calendar'), [])
  } finally {
    for (const [key, descriptor] of restore) {
      if (descriptor) {
        Object.defineProperty(globalThis, key, descriptor)
      } else {
        Reflect.deleteProperty(globalThis, key)
      }
    }
  }
})

test('a notification waiting for the system stops if its app grant is revoked', async () => {
  let granted = true
  let posted = false
  await assert.rejects(handleDeviceCall({
    method: 'device.invoke',
    args: { capability: notification, arguments: { title: '日历', body: '测试通知' } },
    context,
    owner: 'test',
    name: '日历',
    requestId: 'pending-permission',
    signal: new AbortController().signal,
    assertCurrent() {},
    adapter: {
      platform: () => 'macos',
      supported: async () => [notification],
      grants: async () => granted ? [notification] : [],
      changeGrant: async () => {},
      async invoke(_scope, _capability, _args, _id, beforeDispatch) {
        granted = false
        await beforeDispatch?.()
        posted = true
      },
    },
  }), { code: 'DEVICE_PERMISSION_DENIED' })
  assert.equal(posted, false)
})

test('access distinguishes installation, foreground, app consent and OS refusal', async () => {
  let granted = false
  const input = {
    method: 'device.access' as const,
    context,
    owner: 'acct',
    name: 'Test',
    requestId: 'access',
    signal: new AbortController().signal,
    assertCurrent() {},
    args: { capability: notification, action: 'get' },
    adapter: {
      platform: () => 'macos' as const,
      supported: async () => [notification],
      grants: async () => granted ? [notification] : [],
      systemPermission: async () => 'denied' as const,
      changeGrant: async () => {
        granted = true
      },
      invoke: async () => {},
    },
  }
  const status = async (overrides: Partial<Parameters<typeof handleDeviceCall>[0]>) =>
    await handleDeviceCall({ ...input, ...overrides }) as import('@t-box/app-contracts').CapabilityStatus
  assert.equal((await status({ policy: { declared: [notification], installed: [] } })).reason, 'installation')
  assert.equal((await status({ policy: { declared: [], installed: [] } })).reason, 'undeclared')
  assert.equal((await status({ foreground: () => false })).fallback, 'activate')
  assert.equal((await status({})).fallback, 'request')
  const args = { capability: notification, action: 'request' }
  assert.equal((await status({ args, consent: async () => false })).reason, 'denied')
  const approved = await status({ args, consent: async () => true })
  assert.equal(approved.authorized, true)
  assert.equal(approved.available, false)
  assert.equal(approved.fallback, 'settings')
  await assert.rejects(status({ args: { ...args, owner: 'other' } }), { code: 'INVALID_ARGUMENTS' })
})

test('revocation immediately rejects only matching in-flight operations and blocks late dispatch', async () => {
  const { revokePending } = await import('../src/core/native-runtime/permissionRequests')
  let finish!: () => void
  let entered!: () => void
  const started = new Promise<void>((resolve) => {
    entered = resolve
  })
  const waiting = new Promise<void>((resolve) => {
    finish = resolve
  })
  let cancelled = false
  const request = handleDeviceCall({
    method: 'device.invoke',
    context,
    owner: 'acct',
    name: 'Test',
    requestId: 'inflight',
    signal: new AbortController().signal,
    assertCurrent() {},
    args: { capability: notification, arguments: { title: 'Test', body: 'Test' } },
    adapter: {
      platform: () => 'macos',
      supported: async () => [notification],
      grants: async () => [notification],
      changeGrant: async () => {},
      async invoke(_scope, _key, _args, _id, dispatch, signal) {
        signal!.addEventListener('abort', () => {
          cancelled = true
        })
        entered()
        await waiting
        await assert.rejects(async () => dispatch?.(), { code: 'DEVICE_PERMISSION_DENIED' })
      },
    },
  })
  await started
  revokePending('other:calendar', [notification])
  revokePending('acct:calendar', ['share.present'])
  assert.equal(cancelled, false)
  revokePending('acct:calendar', [notification])
  assert.equal(cancelled, true)
  await assert.rejects(request, { code: 'DEVICE_PERMISSION_DENIED' })
  finish()
})

test('a new installation cannot reuse the first installation grant', async () => {
  const get = async (generation: number) => handleDeviceCall({
    method: 'device.access',
    args: { action: 'get', capability: notification },
    context: { ...context, generation },
    owner: 'test',
    name: '日历',
    requestId: 'reinstall',
    signal: new AbortController().signal,
    assertCurrent() {},
    adapter: {
      platform: () => 'macos',
      supported: async () => [notification],
      grants: async (scope) => scope === 'test:calendar' ? [notification] : [],
      changeGrant: async () => {},
      invoke: async () => {},
    },
  })
  assert.equal((await get(1) as { authorized: boolean }).authorized, true)
  assert.equal((await get(2) as { authorized: boolean }).authorized, false)
})

test('capability lookup advertises the calendar download only when the installed app can request it', async () => {
  const key = 'calendar.presentCreate' as const
  for (const installed of [true, false]) {
    const result = await handleDeviceCall({
      context,
      method: 'device.access',
      args: { action: 'get', capability: key },
      policy: { declared: [key], installed: installed ? [key] : [] },
      requestId: 'calendar-fallback',
      signal: new AbortController().signal,
      name: '日历',
      assertCurrent() {},
      adapter: {
        platform: () => 'web',
        supported: async () => [],
        grants: async () => [],
        changeGrant: async () => assert.fail(),
        invoke: async () => assert.fail(),
      },
    }) as { fallback?: string, reason: string }
    assert.equal(result.reason, installed ? 'unsupported' : 'installation')
    assert.equal(result.fallback, installed ? 'native-download' : undefined)
  }
})
