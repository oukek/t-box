/** Stable device namespace per account/app. Guests never inherit a signed-in account's storage. */
const memory = new Map<string, string>()
function scopeKey(appId: string, userId?: string) {
  return `tbox.application-scope.v1.${encodeURIComponent(userId ?? '~guest')}.${appId}`
}

function existingScope(key: string) {
  try {
    const existing = localStorage.getItem(key)
    if (existing && /^[a-f0-9]{64}$/.test(existing)) {
      return existing
    }
  } catch { /* Memory-only mode still keeps the current session isolated. */ }
  return memory.get(key)
}

export function deviceApplicationScope(appId: string, userId?: string, preferred?: string) {
  const key = scopeKey(appId, userId)
  const saved = existingScope(key)
  if (saved) {
    return saved
  }
  const value = preferred && /^[a-f0-9]{64}$/.test(preferred)
    ? preferred
    : Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, '0')).join('')
  try {
    localStorage.setItem(key, value)
  } catch { /* Calculations do not depend on persistence. */ }
  memory.set(key, value)
  return value
}

/** Count SDK payloads only. Inspecting an app must not assign it a new device identity. */
export function deviceStorageUsage(appId: string, userId?: string) {
  try {
    const storage = localStorage
    const scope = existingScope(scopeKey(appId, userId))
    const usage = { records: 0, drafts: 0, bytes: 0 }
    if (!scope) {
      return usage
    }
    const record = `tbox.app.${appId}.${scope}.`
    const draft = `tbox.drafts.v1.${appId}.${scope}.`
    const encoder = new TextEncoder()
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i)
      if (!key || (!key.startsWith(record) && !key.startsWith(draft))) {
        continue
      }
      const value = storage.getItem(key)
      if (value !== null) {
        usage[key.startsWith(record) ? 'records' : 'drafts']++
        usage.bytes += encoder.encode(value).length
      }
    }
    return usage
  } catch {
    return undefined
  }
}
