import type { BridgeRequest, BridgeResponse, HostMethod } from '@t-box/app-contracts'
import type { AppTransport } from '@t-box/app-sdk'
import type { RuntimeTransport } from './runtime'
import { applicationPayloadLimit } from '@t-box/app-contracts'
import { AppSdkError } from '@t-box/app-sdk'
import { ErrorCode } from '../../../error-codes.js'

// One request namespace per connection. A replacement can reuse request IDs
// without receiving replies or cancellations from the previous connection.
export function runtimeRequests(
  transport: Pick<AppTransport, 'call'>,
  endpoint: Pick<RuntimeTransport, 'send'>,
  current: () => boolean,
  initializeStorage?: () => Promise<void>,
) {
  const active = new Map<string, AbortController>()
  let stopped = false
  let storageReady: Promise<void> | undefined
  async function dispatch(r: BridgeRequest) {
    if (stopped || !current()) {
      return
    }
    if (active.has(r.id)) {
      return
    }
    const controller = new AbortController()
    active.set(r.id, controller)
    try {
      if (JSON.stringify(r.args).length > applicationPayloadLimit(r.method)) {
        throw ErrorCode.INTERNAL_APPLICATION_REQUEST_TOO_LARGE()
      }
      // Only storage calls wait for legacy data. The page can mount and connect immediately.
      if (initializeStorage && ['storage.get', 'storage.set', 'storage.remove'].includes(r.method)) {
        storageReady ??= initializeStorage()
        await storageReady
        if (!current() || controller.signal.aborted) {
          return
        }
      }
      const value = await transport.call(r.method as HostMethod, r.args, {
        idempotencyKey: r.options?.idempotencyKey ?? r.id,
        timeoutMs: r.options?.timeoutMs,
        signal: controller.signal,
      })
      if (current() && !controller.signal.aborted) {
        endpoint.send({
          type: 'response',
          id: r.id,
          ok: true,
          data: value,
        } satisfies BridgeResponse)
      }
    } catch (e) {
      if (current() && !controller.signal.aborted) {
        endpoint.send({
          type: 'response',
          id: r.id,
          ok: false,
          error: e instanceof Error ? e.message : '请求失败',
          failure: {
            code: AppSdkError.from(e).code,
            message: AppSdkError.from(e).message,
            status: AppSdkError.from(e).status,
          },
        } satisfies BridgeResponse)
      }
    } finally {
      active.delete(r.id)
    }
  }
  return {
    dispatch,
    get busy() {
      return active.size > 0
    },
    cancel(id: string) {
      active.get(id)?.abort()
    },
    stop() {
      stopped = true
      for (const controller of active.values()) {
        controller.abort()
      }
      active.clear()
    },
  }
}
