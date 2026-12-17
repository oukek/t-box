import type { FilePickOptions } from '@t-box/app-contracts'
import { createApplicationRequestId } from '@t-box/app-contracts'
import { SdkErrorCode } from '@t-box/app-sdk'
import { pickerSources, validateLocalSelection } from '@t-box/app-sdk/browser-picker'

export function decodeDesktopFiles(buffer: ArrayBuffer) {
  const files: File[] = []
  const view = new DataView(buffer)
  const decoder = new TextDecoder()
  let offset = 0
  while (offset < buffer.byteLength) {
    const length = view.getUint32(offset, true)
    offset += 4
    const { name, size, type } = JSON.parse(decoder.decode(new Uint8Array(buffer, offset, length)))
    offset += length
    if (typeof name !== 'string' || /[\\/\0]/.test(name) || typeof type !== 'string' || !Number.isSafeInteger(size) || size < 0 || offset + size > buffer.byteLength) {
      throw SdkErrorCode.INVALID_ARGUMENTS('文件读取不完整')
    }
    files.push(new File([new Uint8Array(buffer, offset, size)], name, { type }))
    offset += size
  }
  return files
}

export async function selectDesktopFiles(key: string, options: FilePickOptions, upload: boolean, signal?: AbortSignal) {
  if (!pickerSources(options, ['files']).length) {
    throw SdkErrorCode.DEVICE_UNSUPPORTED('当前设备不支持所请求的文件来源')
  }
  const { invoke } = await import('@tauri-apps/api/core')
  signal?.throwIfAborted()
  const session = createApplicationRequestId()
  const cancel = () => {
    void invoke('cancel_pick', { key, session }).catch(() => {})
  }
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    const data = await invoke<ArrayBuffer>('pick_files', { key, session, accept: options.accept, multiple: options.multiple, upload })
    signal?.throwIfAborted()
    return validateLocalSelection(decodeDesktopFiles(data), options)
  } catch (cause) {
    if (cause === 'FILE_PICKER_BUSY') {
      throw SdkErrorCode.FILE_PICKER_BUSY()
    }
    throw typeof cause === 'string' ? SdkErrorCode.REQUEST_FAILED(cause) : cause
  } finally {
    signal?.removeEventListener('abort', cancel)
  }
}
