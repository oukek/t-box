import type { DeviceCapability } from '@t-box/app-contracts'
import { SdkErrorCode } from '@t-box/app-sdk'

const pending = new Set<{ scope: string, capabilities: DeviceCapability[], controller: AbortController }>()

export function revokePending(scope: string, capabilities: readonly string[]) {
  for (const item of pending) {
    if (item.scope === scope && item.capabilities.some((key) => capabilities.includes(key))) {
      item.controller.abort(SdkErrorCode.DEVICE_PERMISSION_DENIED('应用授权已撤销'))
    }
  }
}

export async function whileGranted<T>(scope: string, capabilities: DeviceCapability[], lifetime: AbortSignal, action: (signal: AbortSignal) => Promise<T>) {
  const item = { scope, capabilities, controller: new AbortController() }
  const signal = AbortSignal.any([lifetime, item.controller.signal])
  signal.throwIfAborted()
  pending.add(item)
  let rejectAbort!: (error: unknown) => void
  const aborted = new Promise<never>((_, reject) => {
    rejectAbort = reject
  })
  const abort = () => rejectAbort(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  try {
    return await Promise.race([action(signal), aborted])
  } finally {
    pending.delete(item)
    signal.removeEventListener('abort', abort)
  }
}
