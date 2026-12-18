import { onScopeDispose, readonly, ref, watch } from 'vue'
import { application, identity, runtime } from '../runtime'

/** Probe only the current book. Never request wallet details or prompt for credit. */
export function useRecognitionAccess(ledgerId: () => string, canWrite: () => boolean) {
  const client = application.client
  const available = ref(false)
  let pending: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let active = true
  let online = navigator.onLine !== false
  let signedIn = true
  let closed = false

  function stopProbe() {
    clearTimeout(timer)
    pending?.abort()
    pending = undefined
  }

  async function refreshRecognitionAccess(): Promise<boolean> {
    stopProbe()
    const book = ledgerId()
    if (runtime.ios || closed || !online || !signedIn || !identity.user || !book || !canWrite()) {
      available.value = false
      return false
    }
    if (!active) {
      return false
    }
    const controller = new AbortController()
    pending = controller
    let allowed = false
    try {
      const { data } = await client.api.request<{ data: { available: boolean } }>(
        `/ledgers/${encodeURIComponent(book)}/recognition-availability`,
        { method: 'GET' },
        { signal: controller.signal, timeoutMs: 8000 },
      )
      allowed = data.available === true
    } catch { /* Unsupported API, offline and denied requests all leave manual entry available. */ }
    if (pending !== controller) {
      return false
    }
    pending = undefined
    // Other devices can consume or replenish the same account while this window stays open.
    timer = setTimeout(refreshRecognitionAccess, 30000)
    available.value = allowed
    return allowed
  }

  function invalidate() {
    available.value = false
    void refreshRecognitionAccess()
  }
  function close() {
    closed = true
    stopProbe()
    available.value = false
  }

  const stopState = client.lifecycle.subscribe((state) => {
    const wasActive = active && online
    active = state.visibility === 'active'
    online = state.network !== 'offline' && state.network !== 'unreachable'
    if (!online) {
      invalidate()
    } else if (!active) {
      stopProbe()
    } else if (!wasActive) {
      void refreshRecognitionAccess()
    }
  })
  let stopPermissions = client.permissions.onChange(invalidate)
  const stopAuth = client.auth.onChange((session) => {
    // The SDK discards prior permission observers on session transitions.
    stopPermissions()
    stopPermissions = client.permissions.onChange(invalidate)
    signedIn = session.status === 'signed_in'
    invalidate()
  })
  const stopClose = client.runtime.onClose(close)
  watch([ledgerId, canWrite, () => identity.user?.id], invalidate, { immediate: true, flush: 'sync' })
  onScopeDispose(() => {
    close()
    stopState()
    stopAuth()
    stopPermissions()
    stopClose()
  })
  return { recognitionAvailable: readonly(available), refreshRecognitionAccess }
}
