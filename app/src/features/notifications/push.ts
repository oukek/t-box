import type { SystemNotification } from '@t-box/app-contracts'
import { alertsEnabled, mutedApplications } from '@t-box/device-reminders/preferences'
import { reactive, watch } from 'vue'
import { appCatalog } from '../../core/app-runtime/catalog'
import { apiBase, request } from '../../core/network'
import { identity } from '../../core/session'
import { ErrorCode } from './error-codes'
import { openNotificationTarget } from './navigation'
import { channel, deviceAddress, permission, supported, takePushClick } from './pushDevice'
import { markNotification, notifications, openNotifications } from './store'

export const push = reactive({ available: false, enabled: false, busy: false, message: '' })
const endpoint = '/notifications/push'
const key = 'ark.remoteNotifications.v1'
let binding = ''
let epoch = 0
let config: { web: string, ios: boolean, mac: boolean } | undefined
let previousToken = ''
let pending = ''
let opening = false
function saved(user: string) {
  try {
    const data = JSON.parse(localStorage.getItem(key) || 'null')
    return data?.user === user && typeof data.binding === 'string' ? data.binding : ''
  } catch {
    return ''
  }
}
async function unbind(id: string, token: string) {
  if (!id || !token) {
    return
  }
  const response = await fetch(apiBase + endpoint + '/' + encodeURIComponent(id), {
    method: 'DELETE',
    credentials: 'omit',
    redirect: 'error',
    keepalive: true,
    headers: { Authorization: 'Bearer ' + token },
  })
  if (!response.ok && response.status !== 401) {
    throw ErrorCode.INTERNAL_PUSH_UNBIND_FAILED()
  }
}

async function refresh(ask = false, disable = false) {
  const user = identity.user?.id
  const token = identity.token
  if (!user || !supported || identity.verification !== 'verified') {
    return
  }
  const step = ++epoch
  const current = () => step === epoch && identity.user?.id === user && token === identity.token
  push.busy = true
  push.message = ''
  try {
    if (!config && !disable) {
      const response = await request<{ data: NonNullable<typeof config> }>(endpoint)
      if (!current()) {
        return
      }
      config = response.data
      push.available = !!config[channel]
      if (!push.available) {
        notifications.remote = false
      }
    }
    if (!disable && (!push.available || (!ask && !binding))) {
      return
    }
    const granted = !disable && await permission(ask) === 'granted'
    if (!current()) {
      return
    }
    if (!granted) {
      await unbind(binding, token)
      if (current()) {
        binding = ''
        push.enabled = notifications.remote = false
        localStorage.removeItem(key)
        if (!disable) {
          push.message = '请在系统或浏览器设置中允许通知，再重新开启。'
        }
      }
      return
    }
    const address = await deviceAddress(config!.web, current)
    if (!current()) {
      return
    }
    if (!address) {
      throw ErrorCode.INTERNAL_PUSH_DEVICE_UNREGISTERED()
    }
    const result = await request<{ data: string }>(endpoint, {
      method: 'POST',
      body: JSON.stringify({ channel, address, previousBinding: binding || undefined, muted: mutedApplications(user) }),
    })
    if (!current()) {
      if (token !== identity.token) {
        await unbind(result.data, token)
      }
      return
    }
    binding = result.data
    push.enabled = notifications.remote = true
    localStorage.setItem(key, JSON.stringify({ user, binding }))
  } catch {
    if (current()) {
      if (binding && !disable) {
        notifications.remote = false
      }
      push.message = disable ? '未能关闭，请联网后重试。' : '远程推送暂不可用，站内通知仍可查看。'
    }
  } finally {
    if (current()) {
      push.busy = false
    }
  }
}

export function togglePush() {
  return refresh(!binding, !!binding)
}

async function openPending() {
  const user = identity.user?.id
  if (!pending || opening || !user || appCatalog.verifiedAccount !== user || appCatalog.stale || !navigator.onLine) {
    return
  }
  const id = pending
  pending = ''
  const token = identity.token
  opening = true
  try {
    const { data: item } = await request<{ data: SystemNotification }>('/notifications/' + id)
    if (identity.token !== token || item.id !== id || !alertsEnabled(item.sourceAppId)) {
      return
    }
    const target = item.actions[0]?.target
    if (!target || !await openNotificationTarget(target, item.kind === 'reminder' ? id : undefined)) {
      if (token === identity.token) {
        openNotifications()
      }
    }
    if (identity.token === token && !item.read) {
      await markNotification(id)
    }
  } catch {
    if (identity.token === token) {
      openNotifications()
    }
  } finally {
    opening = false
    if (pending) {
      void openPending()
    }
  }
}

export function startPush() {
  const consumed = new Set<string>()
  const receive = (value: unknown) => {
    if (typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value)) {
      if (consumed.has(value)) {
        return
      }
      consumed.add(value)
      if (consumed.size > 128) {
        consumed.delete(consumed.values().next().value!)
      }
      pending = value
      void openPending()
    }
  }
  const message = (event: MessageEvent) => {
    if (event.source && event.source === navigator.serviceWorker.controller) {
      receive(event.data?.arkInbox)
    }
  }
  const url = new URL(location.href)
  if (url.searchParams.has('arkInbox')) {
    receive(url.searchParams.get('arkInbox'))
    url.searchParams.delete('arkInbox')
    history.replaceState(history.state, '', url)
  }
  function leave() {
    epoch++
    pending = ''
    void unbind(binding, previousToken).catch(() => {})
  }
  window.addEventListener('ark-account-leaving', leave)
  const session = watch([() => identity.token, () => identity.user?.id, () => identity.verification], ([token, user]) => {
    epoch++
    if (previousToken && previousToken !== token) {
      pending = ''
      void unbind(binding, previousToken).catch(() => {})
    }
    previousToken = token
    binding = user ? saved(user) : ''
    notifications.remote = !!binding
    Object.assign(push, { available: false, enabled: !!binding, busy: false, message: '' })
    config = undefined
    if (user) {
      void refresh()
    }
  }, { immediate: true })
  const alerts = watch(() => mutedApplications(identity.user?.id || '').join(','), () => {
    if (binding) {
      void refresh()
    }
  })
  const catalog = watch([() => appCatalog.revision, () => appCatalog.verifiedAccount, () => appCatalog.stale], openPending)
  const check = () => {
    if (document.visibilityState !== 'visible') {
      return
    }
    if (channel !== 'web' && supported && identity.user && !pending) {
      const token = identity.token
      void takePushClick().then((id) => token === identity.token && receive(id)).catch(() => {})
    }
    void openPending()
  }
  const resume = () => {
    check()
    if (!push.busy && (binding || !config)) {
      void refresh()
    }
  }
  navigator.serviceWorker?.addEventListener('message', message)
  window.addEventListener('online', resume)
  window.addEventListener('focus', resume)
  document.addEventListener('visibilitychange', check)
  const timer = channel !== 'web' && supported ? setInterval(check, 2000) : undefined
  check()
  return () => {
    epoch++
    clearInterval(timer)
    navigator.serviceWorker?.removeEventListener('message', message)
    window.removeEventListener('online', resume)
    window.removeEventListener('focus', resume)
    document.removeEventListener('visibilitychange', check)
    window.removeEventListener('ark-account-leaving', leave)
    session()
    alerts()
    catalog()
  }
}
