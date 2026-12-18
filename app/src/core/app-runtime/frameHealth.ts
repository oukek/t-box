import { watch } from 'vue'

export interface FrameObserver {
  independent?: boolean
  visible: () => boolean
  stalled: (value: boolean) => void
}

// Only a negotiated, visible SDK channel is expected to respond. A slow
// frame can recover on its own, so never unload it on a missed message.
export function observeFrame(observer: FrameObserver, send: (id: string) => void) {
  const interval = 4000
  let timer: ReturnType<typeof setTimeout> | undefined
  let sequence = 0
  let pending: string | undefined
  let misses = 0
  let sent = 0
  function reset() {
    clearTimeout(timer)
    pending = undefined
    misses = 0
    observer.stalled(false)
  }
  function probe() {
    if ((document.hidden && !observer.independent) || !observer.visible()) {
      reset()
      return
    }
    const now = performance.now()
    // A delayed host timer after system sleep is not evidence of a crash.
    if (pending && now - sent < interval * 2) {
      if (++misses === 2) {
        observer.stalled(true)
      }
    } else {
      misses = 0
    }
    sent = now
    pending = String(++sequence)
    send(pending)
    timer = setTimeout(probe, interval)
  }
  function refresh() {
    reset()
    probe()
  }
  const unwatch = watch(observer.visible, refresh, { immediate: true, flush: 'sync' })
  document.addEventListener('visibilitychange', refresh)
  return {
    alive(id: unknown) {
      if (pending && id === pending) {
        misses = 0
        pending = undefined
        observer.stalled(false)
      }
    },
    stop() {
      unwatch()
      document.removeEventListener('visibilitychange', refresh)
      reset()
    },
  }
}
