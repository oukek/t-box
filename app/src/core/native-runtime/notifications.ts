import { Capacitor } from '@capacitor/core'
import { SdkErrorCode } from '@t-box/app-sdk'

type Permission = 'prompt' | 'denied' | 'granted'

export async function macNotificationPermission(request = false): Promise<Permission> {
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke('notification_permission', { key: window.__TBOX_DESKTOP_KEY__, request })
}

export async function canPostSystemNotifications() {
  if (window.__TBOX_DESKTOP_KEY__) {
    // Published older shells only have fire-and-forget delivery.
    return macNotificationPermission().then(() => true, () => false)
  }
  return Capacitor.getPlatform() === 'ios' && Capacitor.isPluginAvailable('LocalNotifications')
}

export async function postSystemNotification(title: string, body: string, assertCurrent?: () => void, context?: { args: Record<string, unknown>, scope: string }) {
  const args = context?.args ?? {}
  const operation = args.operation
  const scope = context?.scope ?? ''
  const split = scope.lastIndexOf(':')
  const owner = scope.slice(0, split)
  const route = context ? { owner: owner === 'guest' ? null : owner, destination: { appId: scope.slice(split + 1), params: args.params ?? {} } } : undefined
  const at = operation === 'schedule' ? Date.parse(String(args.at)) : undefined
  const scopedKey = JSON.stringify([scope, args.key])
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(scopedKey))
  const id = operation ? 'app-' + Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('') : crypto.randomUUID()
  if (window.__TBOX_DESKTOP_KEY__) {
    const { invoke } = await import('@tauri-apps/api/core')
    if (operation || args.params) {
      await invoke('take_workspace_event', { key: window.__TBOX_DESKTOP_KEY__, kind: 'version' })
    }
    if (operation === 'cancel') {
      assertCurrent?.()
      await invoke('cancel_notification', { key: window.__TBOX_DESKTOP_KEY__, id })
      return { status: 'submitted' } as const
    }
    if (await macNotificationPermission(true) !== 'granted') {
      throw SdkErrorCode.DEVICE_PERMISSION_DENIED('请在系统设置中允许方舟发送通知')
    }
    assertCurrent?.()
    await invoke('post_notification', { key: window.__TBOX_DESKTOP_KEY__, id, title, body, at: at && at / 1000, route: route && JSON.stringify(route) })
  } else if (Capacitor.getPlatform() === 'ios') {
    const { LocalNotifications } = await import('@capacitor/local-notifications')
    const iosId = operation
      ? await navigator.locks.request('tbox.notification.ids', () => {
          const mapKey = 'tbox.notification.' + id
          const known = localStorage.getItem(mapKey)
          if (known) {
            return Number(known)
          }
          if (operation === 'cancel') {
            return 0
          }
          const next = Number(localStorage.getItem('tbox.notification.sequence') || 1800000000) + 1
          if (next >= 1900000000) {
            throw SdkErrorCode.REQUEST_FAILED('定时通知编号已用尽')
          }
          localStorage.setItem('tbox.notification.sequence', String(next))
          localStorage.setItem(mapKey, String(next))
          return next
        })
      : 1 + crypto.getRandomValues(new Uint32Array(1))[0]! % 1799999999
    if (operation === 'cancel') {
      assertCurrent?.()
      if (iosId) {
        await LocalNotifications.cancel({ notifications: [{ id: iosId }] })
      }
      return { status: 'submitted' } as const
    }
    let { display } = await LocalNotifications.checkPermissions()
    if (display === 'prompt' || display === 'prompt-with-rationale') {
      display = (await LocalNotifications.requestPermissions()).display
    }
    if (display !== 'granted') {
      throw SdkErrorCode.DEVICE_PERMISSION_DENIED('请在系统设置中允许方舟发送通知')
    }
    // Keep immediate IDs outside the range reserved for scheduled reminders.

    assertCurrent?.()
    await LocalNotifications.schedule({ notifications: [{ id: iosId, title, body, foreground: true, ...(at ? { schedule: { at: new Date(at) } } : {}), extra: route }] })
  } else {
    throw SdkErrorCode.DEVICE_UNSUPPORTED()
  }
  return { status: 'submitted' } as const
}
