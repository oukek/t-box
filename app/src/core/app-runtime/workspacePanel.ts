import { SdkErrorCode } from '@t-box/app-sdk'
import { shallowRef } from 'vue'

interface Panel {
  app: string
  windowKey?: string
  action: 'read' | 'write' | 'save' | 'share' | 'preview'
  file?: File
  value?: string | Blob
  signal: AbortSignal
  check(): void
  finish(value: unknown): void
}
export const filePanel = shallowRef<Panel>()
export function presentFileAction(method: string, args: Record<string, unknown>, app: string, signal: AbortSignal, check: () => void, windowKey?: string) {
  signal.throwIfAborted()
  if (filePanel.value) {
    throw SdkErrorCode.DEVICE_BUSY()
  }
  const action = args.action as Panel['action']
  if (method === 'files.present') {
    if (!['save', 'share', 'preview'].includes(action) || !(args.file instanceof File) || args.file.size > 32 * 1024 * 1024 || !args.file.name || /[\\/\0]/.test(args.file.name)) {
      throw SdkErrorCode.INVALID_ARGUMENTS()
    }
  } else if (!['read', 'write'].includes(action) || (action === 'write' && !(typeof args.value === 'string' && args.value.length <= 60000) && !(args.value instanceof Blob && args.value.type === 'image/png' && args.value.size <= 16 * 1024 * 1024))) {
    throw SdkErrorCode.INVALID_ARGUMENTS()
  }
  return new Promise((resolve) => {
    const operation = new AbortController()
    const abort = () => finish(action === 'read' ? null : false)
    function finish(value: unknown) {
      if (filePanel.value?.finish !== finish) {
        return
      }
      filePanel.value = undefined
      signal.removeEventListener('abort', abort)
      if (value === false || value === null) {
        operation.abort()
      }
      resolve(value)
    }
    signal.addEventListener('abort', abort, { once: true })
    filePanel.value = {
      app,
      windowKey,
      action,
      file: method === 'files.present' ? args.file as File : undefined,
      value: args.value as Panel['value'],
      signal: operation.signal,
      check() {
        operation.signal.throwIfAborted()
        check()
      },
      finish,
    }
  })
}
