import type { FilePickOptions } from '@t-box/app-contracts'
import { Capacitor } from '@capacitor/core'
import { APPLICATION_FILE_MAX_BYTES, APPLICATION_FILE_MAX_COUNT, createApplicationRequestId } from '@t-box/app-contracts'
import { SdkErrorCode } from '@t-box/app-sdk'
import { pickerOptions, selectBrowserFiles, validateLocalSelection } from '@t-box/app-sdk/browser-picker'
import { NativeFilePicker } from '@t-box/capacitor-file-picker'

export const hasNativeFilePicker = () => Capacitor.getPlatform() === 'ios' && Capacitor.isPluginAvailable('TBoxFilePicker')

export async function selectLocalFiles(options: FilePickOptions = {}, signal?: AbortSignal, upload = false): Promise<File[]> {
  const normalized = pickerOptions(options)
  if (!hasNativeFilePicker()) {
    return selectBrowserFiles(normalized, signal)
  }
  signal?.throwIfAborted()
  const session = createApplicationRequestId()
  const release = () => NativeFilePicker.release({ session })
  const abort = () => {
    void release().catch(() => {})
  }
  signal?.addEventListener('abort', abort, { once: true })
  try {
    const result = await NativeFilePicker.pick({
      ...normalized,
      session,
      maxBytes: upload ? APPLICATION_FILE_MAX_BYTES : 32 * 1024 * 1024,
      limit: upload ? APPLICATION_FILE_MAX_COUNT : 20,
    })
    signal?.throwIfAborted()
    const files: File[] = []
    for (const selected of result.files) {
      const parts: ArrayBuffer[] = []
      let offset = 0
      while (offset < selected.size) {
        signal?.throwIfAborted()
        const { base64 } = await NativeFilePicker.read({ session, id: selected.id, offset })
        const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
        if (!bytes.length || offset + bytes.length > selected.size) {
          throw SdkErrorCode.INVALID_ARGUMENTS('文件读取不完整')
        }
        parts.push(bytes.buffer)
        offset += bytes.length
      }
      files.push(new File(parts, selected.name, { type: selected.type }))
    }
    signal?.throwIfAborted()
    return validateLocalSelection(files, normalized)
  } finally {
    signal?.removeEventListener('abort', abort)
    await release()
  }
}

export function selectHostFiles(options: FilePickOptions, request: { signal: AbortSignal }) {
  return selectLocalFiles(options, request.signal)
}
