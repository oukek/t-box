// Hold a permit only until WebKit commits the document. Never wait for
// application code, storage or SDK initialization before admitting a peer.
export function startupQueue(limit: number, reserveAfterMs?: number) {
  let running = 0
  const queue: { visible(): boolean, admit(): void }[] = []
  let reserve: ReturnType<typeof setTimeout> | undefined
  function pump(extra = 0) {
    while (queue.length && running < limit + extra) {
      running++
      const index = queue.findIndex((item) => item.visible())
      queue.splice(Math.max(0, index), 1)[0].admit()
    }
    // A stuck navigation must not monopolize the only mobile startup slot.
    if (!queue.length || running !== limit) {
      clearTimeout(reserve)
      reserve = undefined
    } else if (reserveAfterMs && reserve === undefined) {
      reserve = setTimeout(() => {
        reserve = undefined
        pump(1)
      }, reserveAfterMs)
    }
  }
  return (signal: AbortSignal, visible: () => boolean) => new Promise<() => void>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason)
      return
    }
    let held = false
    function release() {
      if (held) {
        held = false
        signal.removeEventListener('abort', cancel)
        running--
        pump()
      }
    }
    const entry = {
      visible,
      admit() {
        held = true
        resolve(release)
      },
    }
    function cancel() {
      if (held) {
        release()
      } else {
        queue.splice(queue.indexOf(entry), 1)
        pump()
        reject(signal.reason)
      }
    }
    signal.addEventListener('abort', cancel, { once: true })
    queue.push(entry)
    pump()
  })
}

const mobile = startupQueue(1, 2000)
const desktop = startupQueue(2)
export function acquireNativeStart(isMobile: boolean, signal: AbortSignal, visible: () => boolean) {
  return (isMobile ? mobile : desktop)(signal, visible)
}
