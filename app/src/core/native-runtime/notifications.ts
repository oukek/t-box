import type { DevicePermission } from '@t-box/app-contracts'
import type { DesktopReminderDevice } from '@t-box/device-reminders/desktopDevice'
import { Capacitor } from '@capacitor/core'
import { SdkErrorCode } from '@t-box/app-sdk'

type Permission = 'prompt' | 'denied' | 'granted'

export async function macNotificationPermission(request = false): Promise<Permission> {
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke('notification_permission', { key: window.__TBOX_DESKTOP_KEY__, request })
}

export const desktopReminders: DesktopReminderDevice = {
  permission: macNotificationPermission,
  async pending() {
    const { invoke } = await import('@tauri-apps/api/core')
    return invoke('pending_reminder_ids', { key: window.__TBOX_DESKTOP_KEY__ })
  },
  async cancel(ids) {
    const { invoke } = await import('@tauri-apps/api/core')
    await Promise.all(ids.map((id) => invoke('cancel_notification', { key: window.__TBOX_DESKTOP_KEY__, id: `reminder-${id}` })))
  },
  async schedule(items, owner, clockOffset) {
    const { invoke } = await import('@tauri-apps/api/core')
    const results = await Promise.allSettled(items.map((item) => invoke('post_notification', {
      key: window.__TBOX_DESKTOP_KEY__,
      id: `reminder-${item.id}`,
      title: item.title,
      body: item.body,
      at: (Date.parse(item.at) - clockOffset) / 1000,
      route: JSON.stringify({ owner, key: item.key, destination: item.destination }),
    })))
    for (const result of results) {
      if (result.status === 'rejected') {
        throw result.reason
      }
    }
  },
}

export async function canPostSystemNotifications() {
  if (window.__TBOX_DESKTOP_KEY__) {
    // Published older shells only have fire-and-forget delivery.
    return macNotificationPermission().then(() => true, () => false)
  }
  return Capacitor.getPlatform() === 'ios' && Capacitor.isPluginAvailable('LocalNotifications')
}

export async function readSystemNotificationPermission(): Promise<DevicePermission> {
  try {
    if (window.__TBOX_DESKTOP_KEY__) {
      return await macNotificationPermission()
    }
    if (Capacitor.getPlatform() === 'ios' && Capacitor.isPluginAvailable('LocalNotifications')) {
      const { LocalNotifications } = await import('@capacitor/local-notifications')
      const { display } = await LocalNotifications.checkPermissions()
      return display === 'prompt-with-rationale' ? 'prompt' : display
    }
  } catch { /* An older native bridge may lack a permission query. */ }
  return 'unavailable'
}

export async function postSystemNotification(title: string, body: string, beforeDispatch?: () => void | Promise<void>, context?: { args: Record<string, unknown>, scope: string }) {
  const args = context?.args ?? {}
  const operation = args.operation
  const scope = context?.scope ?? ''
  const split = scope.lastIndexOf(':')
  const owner = scope.slice(0, split)
  const route = context ? { owner: owner === 'guest' ? null : owner, destination: { appId: scope.slice(split + 1).split('#')[0], params: args.params ?? {} } } : undefined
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
      await beforeDispatch?.()
      await invoke('cancel_notification', { key: window.__TBOX_DESKTOP_KEY__, id })
      return { status: 'submitted' } as const
    }
    if (await macNotificationPermission(true) !== 'granted') {
      throw SdkErrorCode.DEVICE_PERMISSION_DENIED('请在系统设置中允许方舟发送通知')
    }
    await beforeDispatch?.()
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
      await beforeDispatch?.()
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

    await beforeDispatch?.()
    await LocalNotifications.schedule({ notifications: [{ id: iosId, title, body, foreground: true, ...(at ? { schedule: { at: new Date(at) } } : {}), extra: route }] })
  } else {
    throw SdkErrorCode.DEVICE_UNSUPPORTED()
  }
  return { status: 'submitted' } as const
}
