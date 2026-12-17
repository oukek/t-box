import type { RuntimeContainer } from './runtime'
import { retireSessionFrame } from '../frameRetirement'

export function iframeContainer(frame: HTMLIFrameElement, origin: string, bootstrap?: MessagePort): RuntimeContainer {
  const channel = new MessageChannel()
  const { port1, port2 } = channel
  let disconnect: (() => void) | undefined
  return {
    embedded: !!frame.closest('.app-window'),
    focus() {
      if (document.activeElement !== frame) {
        frame.focus({ preventScroll: true })
      }
    },
    transport: {
      start(handshake, receive, lost) {
        port1.onmessage = ({ data }) => receive(data)
        port1.onmessageerror = lost
        // Some engines notify peer closure immediately. Keep heartbeats for
        // engines without this event, and for a live but blocked event loop.
        port1.addEventListener('close', lost, { once: true })
        disconnect = () => port1.removeEventListener('close', lost)
        if (bootstrap) {
          // WebKit needs the receiving side to close this port after delivery.
          bootstrap.postMessage(handshake, [port2])
        } else {
          frame.contentWindow!.postMessage(handshake, origin, [port2])
        }
      },
      send(message) {
        port1.postMessage(message)
      },
      close(retire) {
        disconnect?.()
        port1.onmessage = null
        port1.onmessageerror = null
        if (retire) {
          retireSessionFrame(frame, channel)
        } else {
          port1.close()
          port2.close()
        }
      },
    },
  }
}
