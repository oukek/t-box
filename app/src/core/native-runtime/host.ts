import type { ApplicationContext, DeviceCapability, DeviceEnvironment, HostMethod } from '@t-box/app-contracts'
import { DEVICE_PROTOCOL_VERSION, deviceCapabilities, deviceCapabilityLabels } from '@t-box/app-contracts'
import { SdkErrorCode } from '@t-box/app-sdk'
import { accessCapability } from './access'
import { changeDeviceGrant, deviceGrants, devicePlatform, deviceSystemPermission, invokeDevice, supportedDeviceCapabilities } from './adapter'
import { needsForeground, offersDownload } from './capabilityStatus'
import { requestDeviceConsent } from './consent'
import { promptNativeDownload } from './downloads'
import { whileGranted } from './permissionRequests'
import { deviceObject, parseDeviceCapabilities, parseDeviceCapability, parseDeviceInput } from './validation'

export const deviceHostMethods: readonly HostMethod[] = ['device.access', 'device.capabilities', 'device.permissions.request', 'device.permissions.revoke', 'device.invoke']
// Preserve consent for first installs. A reinstall must never inherit it.
export function deviceScope(owner: string | undefined, appId: string, generation = 1) {
  return `${owner || 'guest'}:${appId}${owner && generation > 1 ? '#' + generation : ''}`
}
export function declaredDeviceCapabilities(context: ApplicationContext, bundled: readonly DeviceCapability[] = []) {
  return deviceCapabilities.filter((capability) => bundled.includes(capability) || context.permissions.includes(`device.${capability}`))
}
interface DeviceAdapter {
  platform: typeof devicePlatform
  supported: typeof supportedDeviceCapabilities
  grants: typeof deviceGrants
  systemPermission?: typeof deviceSystemPermission
  changeGrant: typeof changeDeviceGrant
  invoke: typeof invokeDevice
  unavailable?: (capabilities: DeviceCapability[]) => void
}
export const deviceAdapter: DeviceAdapter = { platform: devicePlatform, supported: supportedDeviceCapabilities, grants: deviceGrants, systemPermission: deviceSystemPermission, changeGrant: changeDeviceGrant, invoke: invokeDevice, unavailable: (capabilities) => {
  if (capabilities.length) {
    promptNativeDownload(deviceCapabilityLabels[capabilities[0]!], 'ios')
  }
} }
export async function deviceEnvironment(scope: string, declared: readonly DeviceCapability[], adapter = deviceAdapter): Promise<DeviceEnvironment> {
  const [supported, grants] = await Promise.all([adapter.supported(), adapter.grants(scope)])
  const platform = adapter.platform()
  const capabilities = await Promise.all(deviceCapabilities.map(async (capability) => {
    const available = supported.includes(capability)
    const requested = declared.includes(capability)
    const systemPermission = available && requested ? await adapter.systemPermission?.(capability) : undefined
    const fallback = requested && !available && offersDownload(platform, capability) ? 'native-download' as const : undefined
    return { capability, ...(fallback && { fallback }), supported: available, declared: requested, authorized: requested && grants.includes(capability), ...(systemPermission && { systemPermission }) }
  }))
  return { protocol: DEVICE_PROTOCOL_VERSION, platform, capabilities }
}
/** Caller binding comes from the established transport, never request arguments. */
export interface DeviceCall {
  method: HostMethod
  args: unknown
  context: ApplicationContext
  owner?: string
  name: string
  bundled?: readonly DeviceCapability[]
  requestId: string
  signal: AbortSignal
  assertCurrent(): void
  consent?: typeof requestDeviceConsent
  assertForeground?(): void
  adapter?: typeof deviceAdapter
  policy?: { declared: DeviceCapability[], installed: DeviceCapability[] }
  foreground?(): boolean
  openSettings?(): void
  changed?(): void
}

export async function handleDeviceCall(input: DeviceCall) {
  if (input.signal.aborted) {
    throw SdkErrorCode.APP_CLOSED()
  }
  const args = deviceObject(input.args)
  if (input.method === 'device.invoke' || input.method === 'device.permissions.request') {
    const keys = input.method === 'device.invoke' ? [parseDeviceCapability(args.capability)] : parseDeviceCapabilities(args.capabilities)
    return whileGranted(deviceScope(input.owner, input.context.appId, input.context.generation), keys, input.signal, (signal) => dispatch({ ...input, signal }))
  }
  return dispatch(input)
}

async function dispatch(input: DeviceCall) {
  const adapter = input.adapter ?? deviceAdapter
  const consent = input.consent ?? requestDeviceConsent
  const scope = deviceScope(input.owner, input.context.appId, input.context.generation)
  const declared = input.policy?.installed ?? declaredDeviceCapabilities(input.context, input.bundled)
  const args = deviceObject(input.args)
  const assertGrantRequest = () => {
    input.assertCurrent()
    input.signal.throwIfAborted()
  }
  input.assertCurrent()
  if (input.signal.aborted) {
    throw SdkErrorCode.APP_CLOSED()
  }
  if (input.method === 'device.access') {
    return accessCapability(input, scope, args, declared, adapter)
  }
  if (input.method === 'device.capabilities') {
    if (Object.keys(args).length) {
      throw SdkErrorCode.INVALID_ARGUMENTS()
    }
    return deviceEnvironment(scope, declared, adapter)
  }
  const assertDeclared = async (capabilities: DeviceCapability[]) => {
    if (capabilities.some((capability) => !declared.includes(capability))) {
      throw SdkErrorCode.CAPABILITY_UNAVAILABLE('应用没有声明此设备能力', 403)
    }
    const supported = await adapter.supported()
    if (capabilities.some((capability) => !supported.includes(capability))) {
      const missing = capabilities.filter((capability) => !supported.includes(capability))
      if (missing.every((key) => offersDownload(adapter.platform(), key))) {
        adapter.unavailable?.(missing)
        throw SdkErrorCode.DEVICE_UNSUPPORTED('此功能需在 iPhone 或 iPad App 中使用')
      }
      throw SdkErrorCode.DEVICE_UNSUPPORTED()
    }
  }
  if (['device.permissions.request', 'device.permissions.revoke'].includes(input.method)) {
    if (Object.keys(args).some((key) => key !== 'capabilities')) {
      throw SdkErrorCode.INVALID_ARGUMENTS()
    }
    const capabilities = parseDeviceCapabilities(args.capabilities)
    if (input.method === 'device.permissions.revoke') {
      await adapter.changeGrant(scope, capabilities, false, assertGrantRequest)
    } else {
      await assertDeclared(capabilities)
      input.assertCurrent()
      const granted = await adapter.grants(scope)
      const needed = capabilities.filter((capability) => !granted.includes(capability))
      input.signal.throwIfAborted()
      if (needed.length && await consent(input.name, needed, input.signal)) {
        input.assertCurrent()
        if (input.signal.aborted) {
          throw SdkErrorCode.APP_CLOSED()
        }
        await adapter.changeGrant(scope, needed, true, assertGrantRequest)
      }
    }
    return deviceEnvironment(scope, declared, adapter)
  }
  if (Object.keys(args).some((key) => !['capability', 'arguments'].includes(key))) {
    throw SdkErrorCode.INVALID_ARGUMENTS()
  }
  const capability = parseDeviceCapability(args.capability)
  const requiresForeground = needsForeground(capability)
  if (requiresForeground) {
    input.assertForeground?.()
  }
  const value = parseDeviceInput(capability, args.arguments)
  await assertDeclared([capability])
  const granted = await adapter.grants(scope)
  assertGrantRequest()
  if (!granted.includes(capability)) {
    if (!await consent(input.name, [capability], input.signal)) {
      throw SdkErrorCode.DEVICE_PERMISSION_DENIED()
    }
    input.assertCurrent()
    if (input.signal.aborted) {
      throw SdkErrorCode.APP_CLOSED()
    }
    await adapter.changeGrant(scope, [capability], true, assertGrantRequest)
  } else if (capability === 'calendar.remove' && !await consent(input.name, [capability], input.signal)) {
    throw SdkErrorCode.REQUEST_CANCELLED()
  }
  input.assertCurrent()
  if (input.signal.aborted) {
    throw SdkErrorCode.APP_CLOSED()
  }
  if (requiresForeground) {
    input.assertForeground?.()
  }
  return adapter.invoke(scope, capability, value, input.requestId, async () => {
    const granted = (await adapter.grants(scope)).includes(capability)
    input.assertCurrent()
    input.signal.throwIfAborted()
    if (requiresForeground) {
      input.assertForeground?.()
    }
    if (!granted) {
      throw SdkErrorCode.DEVICE_PERMISSION_DENIED()
    }
  }, input.signal)
}
