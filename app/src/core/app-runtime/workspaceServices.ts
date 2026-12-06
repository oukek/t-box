import type { WorkspaceState } from '@t-box/app-sdk'
import { SdkErrorCode } from '@t-box/app-sdk'
import { ref } from 'vue'
import { apiBase } from '../network'

export const networkState = ref<WorkspaceState['network']>(navigator.onLine ? 'unknown' : 'offline')
let probe: Promise<void> | undefined
let users = 0
let timer: ReturnType<typeof setInterval>
export function probeNetwork() {
  if (!navigator.onLine) {
    networkState.value = 'offline'
    return Promise.resolve()
  }
  probe ??= (async () => {
    try {
      const response = await fetch(apiBase + '/health', { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(5000) })
      const payload = await response.json()
      networkState.value = !navigator.onLine ? 'offline' : response.ok && ['ok', 'degraded'].includes(payload?.data?.status) ? 'reachable' : 'unreachable'
    } catch {
      networkState.value = navigator.onLine ? 'unreachable' : 'offline'
    }
  })().finally(() => {
    probe = undefined
  })
  return probe
}
export function observeNetwork(signal: AbortSignal) {
  if (users++ === 0) {
    window.addEventListener('online', probeNetwork)
    window.addEventListener('offline', probeNetwork)
    timer = setInterval(() => {
      if (!document.hidden) {
        void probeNetwork()
      }
    }, 30000)
    void probeNetwork()
  }
  signal.addEventListener('abort', () => {
    if (--users === 0) {
      clearInterval(timer)
      window.removeEventListener('online', probeNetwork)
      window.removeEventListener('offline', probeNetwork)
    }
  }, { once: true })
}
export async function draftOperation(scope: string, method: string, args: Record<string, unknown>, assertCurrent: () => void) {
  const prefix = 'tbox.drafts.v1.' + scope + '.'
  // Serialize compare-and-swap across browser tabs and simultaneous app windows.
  return navigator.locks.request(prefix, () => {
    assertCurrent()
    const keys = Object.keys(localStorage).filter((key) => key.startsWith(prefix))
    if (method === 'drafts.list') {
      return keys.map((key) => JSON.parse(localStorage.getItem(key)!))
    }
    if (typeof args.key !== 'string' || !/^[\w.-]{1,80}$/.test(args.key)) {
      throw SdkErrorCode.INVALID_STORAGE_KEY()
    }
    const key = prefix + args.key
    const previous = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (method === 'drafts.remove') {
      if (!previous || previous.revision !== args.revision) {
        return false
      }
      localStorage.removeItem(key)
      return true
    }
    if ((previous?.revision ?? null) !== args.previous) {
      throw SdkErrorCode.INVALID_STORAGE_VALUE('草稿已变化，请重新读取')
    }
    const value = { key: args.key, value: args.value, revision: crypto.randomUUID() }
    const encoded = JSON.stringify(value)
    if (args.value === undefined || encoded.length > 1900000 || (!previous && keys.length >= 100)) {
      throw SdkErrorCode.INVALID_STORAGE_VALUE('草稿超过本机保存限制')
    }
    localStorage.setItem(key, encoded)
    return value
  })
}
