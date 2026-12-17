import type { Incoming } from './incomingShares'
import { Capacitor } from '@capacitor/core'
import { markDeviceReminderSeen } from '@t-box/device-reminders/deviceReminders'
import { openApplication } from '../navigation'
import { request } from '../network'
import { identity } from '../session'
import { isInstalled } from './catalog'

let pendingClick: { owner: string | null, key?: string, destination: Awaited<ReturnType<typeof openApplication>>, expires: number } | undefined

export async function listenForNativeShare(check: () => void) {
  const { NativeFilePicker } = await import('@t-box/capacitor-file-picker')
  return NativeFilePicker.addListener('shareCheck', check)
}

export async function collectNativeIncoming(acceptShare: boolean): Promise<Incoming | undefined> {
  interface Packet { id: string, expiresAt?: number, text: string, files: { name: string, type?: string, data: string }[] }
  let share: Packet | undefined
  let discard: (() => Promise<unknown>) | undefined
  if (window.__TBOX_DESKTOP_KEY__) {
    const { invoke } = await import('@tauri-apps/api/core')
    const key = window.__TBOX_DESKTOP_KEY__
    if (identity.ready) {
      const raw = await invoke<string | null>('take_workspace_event', { key, kind: 'notification' })
      if (raw) {
        const route = JSON.parse(raw)
        pendingClick = { ...route, expires: Date.now() + 60000 }
      }
      if (pendingClick && (pendingClick.expires <= Date.now() || pendingClick.owner !== (identity.user?.id ?? null))) {
        pendingClick = undefined
      }
      if (pendingClick && isInstalled(pendingClick.destination.appId)) {
        const { destination, key, owner } = pendingClick
        pendingClick = undefined
        const reminderKey = typeof key === 'string' && owner ? key : undefined
        if (reminderKey) {
          markDeviceReminderSeen(reminderKey)
        }
        await openApplication(destination)
        if (reminderKey && identity.user?.id === owner && navigator.onLine) {
          void request('/notifications/reminders/read', { method: 'PATCH', body: JSON.stringify({ key: reminderKey }) }).catch(() => {})
        }
      }
    }
    if (acceptShare) {
      const raw = await invoke<string | null>('take_workspace_event', { key, kind: 'share' })
      if (raw) {
        const packet: Packet = JSON.parse(raw)
        share = packet
        discard = () => invoke('take_workspace_event', { key, kind: 'share', acknowledge: packet.id })
      }
    }
  } else if (acceptShare && Capacitor.getPlatform() === 'ios') {
    const { NativeFilePicker } = await import('@t-box/capacitor-file-picker')
    share = (await NativeFilePicker.takeShare()).share
    const id = share?.id
    if (id) {
      discard = () => NativeFilePicker.takeShare({ acknowledge: id })
    }
  }
  if (!share || !discard) {
    return
  }
  const types: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic', gif: 'image/gif', pdf: 'application/pdf', txt: 'text/plain' }
  return { id: share.id, expiresAt: share.expiresAt, discard, text: share.text, files: share.files.map((f) => new File([Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0))], f.name, { type: f.type ?? types[f.name.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream' })) }
}
