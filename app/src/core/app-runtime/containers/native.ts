import type { RuntimeContainer } from './runtime'
import { ErrorCode } from '../../../error-codes'

export interface NativeViewHost {
  post(command: { id: string, action: 'open' | 'message' | 'focus' | 'close', payload?: object }): void
}

// Installed only in the privileged host view. Native code derives the return
// address from the sending WKWebView, never from an application's message.
export function nativeContainers(host: NativeViewHost) {
  const endpoints = new Map<string, { receive(message: unknown): void, lost(): void }>()
  return {
    receive(id: string, message: unknown, terminated = false) {
      const endpoint = endpoints.get(id)
      if (terminated) {
        endpoints.delete(id)
        endpoint?.lost()
      } else {
        endpoint?.receive(message)
      }
    },
    create(embedded: boolean): RuntimeContainer & { readonly id: string } {
      const id = crypto.randomUUID()
      let used = false
      function post(action: 'open' | 'message' | 'focus' | 'close', payload?: object) {
        try {
          host.post({ action, id, payload })
        } catch {
          // A detached native handler cannot be used to notify the renderer.
          // Retire locally before reporting failure to avoid recursive sends.
          const endpoint = endpoints.get(id)
          endpoints.delete(id)
          if (endpoint) {
            queueMicrotask(endpoint.lost)
          }
        }
      }
      return {
        id,
        embedded,
        focus() {
          if (endpoints.has(id)) {
            post('focus')
          }
        },
        transport: {
          start(handshake, receive, lost) {
            if (used) {
              throw ErrorCode.INTERNAL_APPLICATION_CONTAINER_REUSED()
            }
            used = true
            endpoints.set(id, { receive, lost })
            post('open', handshake)
          },
          send(payload) {
            if (endpoints.has(id)) {
              post('message', payload)
            }
          },
          close() {
            if (endpoints.delete(id)) {
              post('close')
            }
          },
        },
      }
    },
  }
}
