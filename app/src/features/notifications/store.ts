import type { NotificationInbox, SystemNotification } from '@t-box/app-contracts'
import { alertsEnabled } from '@t-box/device-reminders/preferences'
import { reactive, watch } from 'vue'
import { macNotificationPermission } from '../../core/native-runtime/notifications'
import { chatWebSocketUrl, request } from '../../core/network'
import { identity } from '../../core/session'
import { uniqueNotifications } from './groups'

export const notifications = reactive({
  remote: false,
  open: false,
  filter: 'all' as 'all' | 'unread',
  items: [] as SystemNotification[],
  ready: false,
  toast: null as SystemNotification | null,
  latestDelivery: null as string | null,
  unread: 0,
  nextCursor: null as string | null,
  loading: false,
  error: '',
})
let epoch = 0
let revision = 0
const known = new Set<string>()
let newestSeen = ''
async function postNativeNotification(item: SystemNotification, account: number) {
  try {
    if (await macNotificationPermission() !== 'granted') {
      return
    }
    const { invoke } = await import('@tauri-apps/api/core')
    if (account !== epoch || !alertsEnabled(item.sourceAppId)) {
      return
    }
    await invoke('post_notification', { key: window.__TBOX_DESKTOP_KEY__, id: item.id, title: item.title, body: item.body ?? '' })
  } catch {
    // Older desktop cores still receive the inbox and the in-app toast.
  }
}
let controller: AbortController | undefined
export function openNotifications() {
  notifications.open = true
  notifications.toast = null
  void loadNotifications()
}
export async function loadNotifications(append = false, announce = false) {
  if (!identity.user || !navigator.onLine || (append && (!notifications.nextCursor || notifications.loading))) {
    return
  }
  controller?.abort()
  const current = ++revision
  const account = epoch
  const filter = notifications.filter
  const params = new URLSearchParams({ filter })
  if (append && notifications.nextCursor) {
    params.set('cursor', notifications.nextCursor)
  }
  controller = new AbortController()
  notifications.loading = true
  notifications.error = ''
  try {
    // Preserve loaded pages during invalidation/read updates instead of jumping back to page one.
    const wanted = append ? 30 : Math.max(30, notifications.items.length)
    const items: SystemNotification[] = []
    let data: NotificationInbox
    do {
      data = (await request<{ data: NotificationInbox }>(`/notifications?${params}`, { signal: controller.signal })).data
      items.push(...data.items)
      if (data.nextCursor) {
        params.set('cursor', data.nextCursor)
      }
      if (append || current !== revision || account !== epoch || filter !== notifications.filter) {
        break
      }
    } while (data.nextCursor && items.length < wanted)
    if (current !== revision || account !== epoch || filter !== notifications.filter) {
      return
    }
    // Keep the first (newest) copy across overlapping cursor pages before any side effects.
    const unique = uniqueNotifications(items)
    // Filtering the panel must not filter this device's delivery stream.
    let delivery = unique
    if (filter === 'unread' && announce && !append) {
      const head = await request<{ data: NotificationInbox }>('/notifications?filter=all', { signal: controller.signal })
      if (current !== revision || account !== epoch || filter !== notifications.filter) {
        return
      }
      delivery = uniqueNotifications([...head.data.items, ...unique])
    }
    // A different device can mark a new notification read before this socket refresh.
    const fresh = (item: SystemNotification) => !append && item.kind !== 'reminder' &&
      alertsEnabled(item.sourceAppId) && !known.has(item.id) && item.createdAt >= newestSeen
    const incoming = delivery.find(fresh)
    if (announce && notifications.ready && !notifications.open && incoming) {
      notifications.latestDelivery = incoming.id
      if (document.visibilityState === 'visible') {
        notifications.toast = incoming
      }
    }
    if (window.__TBOX_DESKTOP_KEY__ && !notifications.remote && notifications.ready && !append) {
      for (const item of [...delivery].reverse()) {
        // ReminderHost owns scheduled alarms and the foreground fallback.
        if (fresh(item)) {
          void postNativeNotification(item, account)
        }
      }
    }
    for (const item of delivery) {
      if (item.createdAt > newestSeen) {
        newestSeen = item.createdAt
      }
      known.add(item.id)
    }
    if (known.size > 1000) {
      const recent = [...known].slice(-500)
      known.clear()
      recent.forEach((id) => known.add(id))
    }
    notifications.ready = true
    notifications.items = append ? uniqueNotifications([...notifications.items, ...unique]) : unique
    notifications.unread = data.unread
    notifications.nextCursor = data.nextCursor
  } catch (cause) {
    if (current === revision && account === epoch) {
      notifications.error = cause instanceof Error ? cause.message : '通知暂时不可用，请重试'
    }
  } finally {
    if (current === revision && account === epoch) {
      notifications.loading = false
    }
  }
}
export async function markNotification(id?: string, read = true) {
  const account = epoch
  await request(id ? `/notifications/${encodeURIComponent(id)}/read` : '/notifications/read', {
    method: 'PATCH',
    ...(id ? { body: JSON.stringify({ read }) } : {}),
  })
  if (account === epoch) {
    await loadNotifications()
  }
}

/** One authenticated invalidation stream for every surface. Foreground HTTP is the offline fallback. */
export function startNotificationSync() {
  let disposed = false
  let socket: WebSocket | undefined
  let reconnect: ReturnType<typeof setTimeout> | undefined
  let heartbeat: ReturnType<typeof setInterval> | undefined
  let debounce: ReturnType<typeof setTimeout> | undefined
  let failures = 0
  let lastMessage = 0
  const disconnect = () => {
    clearTimeout(reconnect)
    clearTimeout(debounce)
    clearInterval(heartbeat)
    const old = socket
    socket = undefined
    old?.close()
  }
  const refresh = (announce = false) => {
    clearTimeout(debounce)
    debounce = setTimeout(() => {
      void loadNotifications(false, announce)
    }, 150)
  }
  const connect = () => {
    if (disposed || !identity.user || !identity.token || !navigator.onLine || socket) {
      return
    }
    const account = epoch
    const token = identity.token
    let active: WebSocket
    try {
      active = new WebSocket(chatWebSocketUrl('/notifications/ws'))
    } catch {
      reconnect = setTimeout(connect, 30000)
      return
    }
    socket = active
    active.onopen = () => {
      if (account !== epoch || token !== identity.token) {
        active.close()
        return
      }
      lastMessage = Date.now()
      active.send(JSON.stringify({ type: 'authenticate', token }))
    }
    active.onmessage = (event) => {
      if (account !== epoch || socket !== active) {
        return
      }
      lastMessage = Date.now()
      try {
        const value = JSON.parse(event.data)
        if (value.type === 'ready') {
          failures = 0
          refresh(true)
          clearInterval(heartbeat)
          heartbeat = setInterval(() => {
            if (Date.now() - lastMessage > 45000) {
              active.close()
            } else if (active.readyState === WebSocket.OPEN) {
              active.send(JSON.stringify({ type: 'ping' }))
            }
          }, 20000)
        } else if (value.type === 'notifications.changed') {
          refresh(true)
        }
      } catch {
        active.close()
      }
    }
    active.onclose = () => {
      if (account !== epoch || socket !== active || disposed) {
        return
      }
      socket = undefined
      clearInterval(heartbeat)
      reconnect = setTimeout(connect, Math.min(30000, 1000 * 2 ** Math.min(failures++, 5)))
    }
    active.onerror = () => active.close()
  }
  const stop = watch([() => identity.user?.id, () => identity.token], () => {
    epoch++
    revision++
    controller?.abort()
    disconnect()
    known.clear()
    newestSeen = ''
    Object.assign(notifications, { open: false, ready: false, toast: null, latestDelivery: null, filter: 'all', unread: 0, items: [], nextCursor: null, error: '', loading: false })
    failures = 0
    if (identity.user) {
      void loadNotifications()
      connect()
    }
  }, { immediate: true, flush: 'sync' })
  const foreground = () => {
    if (document.visibilityState === 'visible') {
      refresh(true)
      connect()
    }
  }
  const offline = () => {
    disconnect()
  }
  const fallback = setInterval(() => {
    if ((!socket || socket.readyState !== WebSocket.OPEN) && (window.__TBOX_DESKTOP_KEY__ || document.visibilityState === 'visible')) {
      refresh(true)
      connect()
    }
  }, 30000)
  window.addEventListener('online', foreground)
  window.addEventListener('offline', offline)
  window.addEventListener('focus', foreground)
  document.addEventListener('visibilitychange', foreground)
  return () => {
    disposed = true
    stop()
    epoch++
    revision++
    controller?.abort()
    disconnect()
    clearInterval(fallback)
    window.removeEventListener('online', foreground)
    window.removeEventListener('offline', offline)
    window.removeEventListener('focus', foreground)
    document.removeEventListener('visibilitychange', foreground)
  }
}
