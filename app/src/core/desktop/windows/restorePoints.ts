import type { AppWindow } from './windowWorkspace'

type FindWindow = (key: string) => AppWindow | undefined
let committed: (() => Promise<boolean>) | undefined
let findWindow: FindWindow | undefined

export function bindRestoreWindows(find: FindWindow, commit?: () => Promise<boolean>) {
  committed = commit
  findWindow = find
  return () => {
    if (findWindow === find) {
      findWindow = undefined
      committed = undefined
    }
  }
}

export function windowCheckpointCommitted() {
  return committed?.() ?? Promise.resolve(false)
}

/** Session storage is for stable route identifiers, never commands or incoming payloads. */
export function validRestoreParams(value: unknown): value is Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const fields = Object.entries(value)
  return fields.length <= 12 && fields.every(([key, text]) =>
    /^[a-z]\w{0,39}$/i.test(key) && !/^(?:incomingShare|constructor|prototype|token|password|authorization|code|action|command)$/i.test(key) &&
    typeof text === 'string' && /^[\w./:@+-]{0,160}$/.test(text))
}

// Opt-in data only. Keep it out of URLs, history, window titles and commands.
export function validWindowState(value: unknown): value is Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const entries = Object.entries(value)
  return entries.length <= 64 && entries.every(([name, text]) =>
    /^[a-z]\w{0,63}$/i.test(name) && !/^(?:constructor|prototype|token|password|authorization|command|action)$/i.test(name) &&
    typeof text === 'string') && JSON.stringify(value).length <= 32768
}

export function windowRecovery(appId: string, key: string) {
  const item = findWindow?.(key)
  if (!item || item.appId !== appId || item.restoreRevoked || item.restoreParams === null || item.destination.params?.incomingShare) {
    return
  }
  return { restored: item.restoredSession, params: item.restoreParams }
}

export function restoredWindowState(appId: string, key: string, releaseId: string) {
  const item = findWindow?.(key)
  if (item?.appId === appId && !item.restoreRevoked && item.checkpoint?.releaseId === releaseId) {
    return { ...item.checkpoint.fields }
  }
}

export function setWindowRestorePoint(appId: string, key: string, params: unknown, title?: unknown, fields?: unknown, releaseId?: string) {
  const item = findWindow?.(key)
  if (!item || item.appId !== appId || item.restoreRevoked || (params !== null && !validRestoreParams(params))) {
    return false
  }
  if (fields !== undefined && (!releaseId || !validWindowState(fields) || params === null || item.destination.params?.incomingShare)) {
    return false
  }
  if (title !== undefined) {
    if (typeof title !== 'string' || title.length > 120 || /[\r\n\t]/.test(title)) {
      return false
    }
    // Live labels may contain document names. Keep them out of the snapshot.
    if (key !== appId && title.trim()) {
      item.title = title.trim()
    }
  }
  item.checkpoint = fields && releaseId ? { releaseId, fields: { ...fields } } : undefined
  item.restoreParams = params === null ? null : { ...params }
  return true
}

export function invalidateWindowRestore(appId: string, key: string) {
  const item = findWindow?.(key)
  if (item?.appId === appId) {
    item.checkpoint = undefined
    item.restoreParams = null
    item.restoredSession = false
    item.restoreRevoked = true
  }
}
