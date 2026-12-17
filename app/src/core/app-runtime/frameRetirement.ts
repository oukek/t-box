// WebKit can discard queued messages if either the port or iframe is removed
// immediately. Host permissions and inbound calls must stop synchronously.
const retiring = new WeakMap<HTMLIFrameElement, Promise<void>>()

export function retireSessionFrame(frame: HTMLIFrameElement, channel: MessageChannel) {
  channel.port1.onmessage = null
  retiring.set(frame, new Promise<void>((resolve) => {
    window.setTimeout(() => {
      channel.port1.close()
      channel.port2.close()
      retiring.delete(frame)
      resolve()
    }, 80)
  }))
}

export function removeWindow(element: Element, done: () => void) {
  const frame = element.querySelector('iframe')
  const pending = frame && retiring.get(frame)
  if (pending && element instanceof HTMLElement) {
    element.inert = true
    element.style.display = 'none'
    void pending.then(done)
  } else {
    done()
  }
}
