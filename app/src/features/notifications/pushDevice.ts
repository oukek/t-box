import { Capacitor } from '@capacitor/core'
import { macNotificationPermission, readSystemNotificationPermission } from '../../core/native-runtime/notifications'
import { ErrorCode } from './error-codes'

export const channel = window.__TBOX_DESKTOP_KEY__ ? 'mac' : Capacitor.getPlatform() === 'ios' ? 'ios' : 'web'
export const supported = channel === 'mac' || (channel === 'ios'
  ? Capacitor.isPluginAvailable('TBoxDeviceRuntime')
  : window.isSecureContext && 'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window)

async function nativeState(kind: 'push-register' | 'push-click' | 'push-token') {
  if (channel === 'mac') {
    const { invoke } = await import('@tauri-apps/api/core')
    return invoke<string | null>('take_workspace_event', { key: window.__TBOX_DESKTOP_KEY__, kind })
  }
  const { DeviceRuntime } = await import('@t-box/capacitor-device-runtime')
  const state = await DeviceRuntime.pushState({ register: kind === 'push-register', take: kind === 'push-click' })
  return kind === 'push-click' ? state.click : state.token
}

export async function permission(ask: boolean) {
  if (channel === 'web') {
    return ask ? Notification.requestPermission() : Notification.permission
  }
  if (channel === 'mac') {
    return macNotificationPermission(ask)
  }
  if (ask) {
    const { LocalNotifications } = await import('@capacitor/local-notifications')
    return (await LocalNotifications.requestPermissions()).display
  }
  return readSystemNotificationPermission()
}

export async function deviceAddress(key: string, current: () => boolean) {
  if (channel === 'web') {
    const registration = await navigator.serviceWorker.getRegistration()
    if (!registration?.active || !registration.pushManager) {
      throw ErrorCode.INTERNAL_PUSH_NOT_READY()
    }
    const bytes = Uint8Array.from(atob(key.replaceAll('-', '+').replaceAll('_', '/')), (s) => s.charCodeAt(0))
    const previous = await registration.pushManager.getSubscription()
    if (!current()) {
      return
    }
    if (previous) {
      const old = previous.options.applicationServerKey
      if (old && old.byteLength === bytes.length && new Uint8Array(old).every((b, i) => b === bytes[i])) {
        return previous.toJSON()
      }
      await previous.unsubscribe()
    }
    if (current()) {
      return (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes })).toJSON()
    }
    return
  }
  let token = await nativeState('push-register')
  for (let attempt = 0; current() && !token && attempt < 20; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 400))
    token = await nativeState('push-token')
  }
  return token ? { token } : undefined
}

export async function takePushClick() {
  return nativeState('push-click')
}
