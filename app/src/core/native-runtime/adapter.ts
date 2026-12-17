import type { DeviceCapability } from '@t-box/app-contracts'
import { Capacitor } from '@capacitor/core'
import { deviceCapabilities } from '@t-box/app-contracts'
import { SdkErrorCode } from '@t-box/app-sdk'
import { canShareData, webDeviceCapabilities } from './browserCapabilities'
import { promptNativeDownload } from './downloads'
import { canPostSystemNotifications, postSystemNotification, readSystemNotificationPermission } from './notifications'
import { revokePending } from './permissionRequests'

const native = () => Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'ios'
const hasNativeBridge = () => native() && Capacitor.isPluginAvailable('TBoxDeviceRuntime')
export const devicePlatform = () => window.__TBOX_DESKTOP_KEY__ ? 'macos' : Capacitor.getPlatform() as 'web' | 'ios' | 'android'
export async function loadNativeDevice() {
  if (!native()) {
    promptNativeDownload('本机设备功能', 'ios')
    throw SdkErrorCode.DEVICE_UNSUPPORTED()
  }
  if (!hasNativeBridge()) {
    throw SdkErrorCode.DEVICE_UNSUPPORTED('当前版本的方舟不提供此设备能力')
  }
  // The plugin proxy supplies a callable `then`. Resolve the module, not the proxy.
  return import('@t-box/capacitor-device-runtime')
}
const grantKey = (scope: string) => `tbox.device-grants.v1.${scope}`
export const deviceGrantsChanged = 'tbox:device-grants-changed'
export async function deviceSystemPermission(capability: DeviceCapability) {
  if (capability === 'notifications.post') {
    return readSystemNotificationPermission()
  }
  if (native() && capability.startsWith('calendar.') && capability !== 'calendar.presentCreate') {
    try {
      const { DeviceRuntime } = await loadNativeDevice()
      return (await DeviceRuntime.calendarPermission({ full: capability !== 'calendar.create' })).status
    } catch {
      return 'unavailable' as const
    }
  }
}
export async function supportedDeviceCapabilities(): Promise<string[]> {
  const notifications = await canPostSystemNotifications() ? ['notifications.post'] : []
  if (native()) {
    if (!hasNativeBridge()) {
      return []
    }
    const { DeviceRuntime } = await loadNativeDevice()
    const { capabilities } = await DeviceRuntime.environment()
    return capabilities.filter((value) => value !== 'notifications.post' || notifications.length > 0)
  }
  if (devicePlatform() === 'android') {
    return []
  }
  return [...notifications, ...webDeviceCapabilities(navigator)]
}
function decodeGrants(raw: string | null): string[] {
  try {
    const value: unknown = JSON.parse(raw || '[]')
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
  } catch {
    return []
  }
}
function localGrants(scope: string) {
  try {
    return decodeGrants(localStorage.getItem(grantKey(scope)))
  } catch {
    return []
  }
}
export async function deviceGrants(scope: string): Promise<string[]> {
  if (native()) {
    return hasNativeBridge() ? (await (await loadNativeDevice()).DeviceRuntime.permissions({ scope })).capabilities : []
  }
  return localGrants(scope)
}
export async function changeDeviceGrant(scope: string, capabilities: DeviceCapability[], allow: boolean, assertCurrent?: () => void) {
  if (native()) {
    const { DeviceRuntime: device } = await loadNativeDevice()
    assertCurrent?.()
    await (allow ? device.grant({ scope, capabilities }) : device.revoke({ scope, capabilities }))
  } else {
    const key = grantKey(scope)
    const update = () => {
      assertCurrent?.()
      const values = new Set(localGrants(scope))
      for (const capability of capabilities) {
        if (allow) {
          values.add(capability)
        } else {
          values.delete(capability)
        }
      }
      localStorage.setItem(key, JSON.stringify([...values]))
    }
    if (navigator.locks) {
      await navigator.locks.request(key, update)
    } else {
      update()
    }
  }
  if (!allow) {
    revokePending(scope, capabilities)
  }
  window.dispatchEvent(new CustomEvent(deviceGrantsChanged, { detail: { scope, revoked: !allow } }))
}
export async function invokeDevice(scope: string, capability: DeviceCapability, args: Record<string, unknown>, requestId: string, beforeDispatch?: () => void | Promise<void>, signal?: AbortSignal): Promise<unknown> {
  if (capability === 'notifications.post') {
    return postSystemNotification(String(args.title), String(args.body), beforeDispatch, { args, scope })
  }
  if (native()) {
    const { DeviceRuntime: device } = await loadNativeDevice()
    await beforeDispatch?.()
    const cancel = () => {
      void device.cancel({ scope, requestId }).catch(() => {})
    }
    signal?.throwIfAborted()
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      return await device.invoke({ scope, capability, arguments: args, requestId })
    } finally {
      signal?.removeEventListener('abort', cancel)
    }
  }
  await beforeDispatch?.()
  signal?.throwIfAborted()
  if (capability === 'phone.dial' && webDeviceCapabilities(navigator).includes('phone.dial')) {
    location.href = `tel:${encodeURIComponent(String(args.number))}`
    return { status: 'handed_off' }
  }
  if (capability === 'share.present') {
    const data = { title: args.title as string | undefined, text: String(args.text) }
    if (!canShareData(navigator, data)) {
      throw SdkErrorCode.DEVICE_UNSUPPORTED('当前环境无法分享此内容')
    }
    try {
      await navigator.share(data)
      return { status: 'shared' }
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === 'AbortError') {
        return { status: 'cancelled' }
      }
      throw cause
    }
  }
  throw SdkErrorCode.DEVICE_UNSUPPORTED()
}

export function observeDevicePermissions(scope: string, changed: () => void, revoked?: () => void) {
  const local = (event: Event) => {
    const detail = (event as CustomEvent).detail
    if (detail?.scope === scope) {
      if (detail.revoked) {
        revoked?.()
      }
      changed()
    }
  }
  const storage = (event: StorageEvent) => {
    if (event.key === grantKey(scope) || event.key === null) {
      const granted = localGrants(scope)
      if (event.key === null || decodeGrants(event.oldValue).some((key) => !granted.includes(key))) {
        revoked?.()
      }
      revokePending(scope, deviceCapabilities.filter((key) => !granted.includes(key)))
      changed()
    }
  }
  window.addEventListener(deviceGrantsChanged, local)
  window.addEventListener('storage', storage)
  window.addEventListener('focus', changed)
  document.addEventListener('visibilitychange', changed)
  return () => {
    window.removeEventListener(deviceGrantsChanged, local)
    window.removeEventListener('storage', storage)
    window.removeEventListener('focus', changed)
    document.removeEventListener('visibilitychange', changed)
  }
}
