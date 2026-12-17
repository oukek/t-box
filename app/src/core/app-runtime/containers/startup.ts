import type { RuntimeContainer } from './runtime'

// A committed main document can still be waiting for a script or stylesheet.
// Never replay a window that has already contacted the SDK, even if ready()
// is delayed by a permission prompt or storage initialization.
export function watchFirstContact(container: RuntimeContainer, retry: () => void): RuntimeContainer {
  const endpoint = container.transport
  let waiting = true
  let timer: ReturnType<typeof setTimeout> | undefined
  function stop() {
    waiting = false
    clearTimeout(timer)
  }
  return {
    ...container,
    transport: {
      start(handshake, receive, lost) {
        void container.documentCommitted?.then(() => {
          if (waiting) {
            timer = setTimeout(() => {
              stop()
              retry()
            }, 4000)
          }
        })
        endpoint.start(handshake, (message) => {
          if (waiting) {
            stop()
          }
          receive(message)
        }, () => {
          stop()
          lost()
        })
      },
      send: (message) => endpoint.send(message),
      close(retire) {
        stop()
        endpoint.close(retire)
      },
    },
  }
}
