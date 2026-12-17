import { shallowRef } from 'vue'

const muted = shallowRef(new Set<string>())
const key = (user: string) => 'tbox.notifications.muted.v1:' + user
let owner = ''

export function loadNotificationPreferences(user: string) {
  owner = user
  let values: unknown
  try {
    values = JSON.parse(localStorage.getItem(key(user)) || '[]')
  } catch {}
  muted.value = new Set(user && Array.isArray(values) ? values.filter((id) => typeof id === 'string') : [])
}

export function alertsEnabled(appId: string) {
  return !muted.value.has(appId)
}

export function saveAlertsEnabled(user: string, appId: string, enabled: boolean) {
  if (!user || user !== owner) {
    return false
  }
  const next = new Set(muted.value)
  if (enabled) {
    next.delete(appId)
  } else {
    next.add(appId)
  }
  localStorage.setItem(key(user), JSON.stringify([...next]))
  muted.value = next
  return true
}

export function mutedApplications(user: string) {
  return user && owner === user ? [...muted.value] : []
}
