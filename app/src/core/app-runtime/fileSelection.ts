import type { FilePickerSource, FilePickOptions } from '@t-box/app-contracts'
import { Capacitor } from '@capacitor/core'
import { APPLICATION_FILE_MAX_BYTES, APPLICATION_FILE_MAX_COUNT, createApplicationRequestId } from '@t-box/app-contracts'
import { SdkErrorCode } from '@t-box/app-sdk'
import { browserFileSources, pickerOptions, selectBrowserFiles, validateLocalSelection, withPickerSources } from '@t-box/app-sdk/browser-picker'
import { NativeFilePicker } from '@t-box/capacitor-file-picker'
import { cameraPermissionHelp } from '../native-runtime/camera-permission'
import { selectDesktopFiles } from './desktopFilePicker'

const hasIosFilePicker = () => Capacitor.getPlatform() === 'ios' && Capacitor.isPluginAvailable('TBoxFilePicker')

export const hasNativeFilePicker = () => !!window.__TBOX_DESKTOP_PICKER__ || hasIosFilePicker()

export async function localFileSources(): Promise<FilePickerSource[]> {
  if (window.__TBOX_DESKTOP_PICKER__) {
    return ['files']
  }
  if (hasIosFilePicker()) {
    try {
      return (await NativeFilePicker.sources()).sources
    } catch (error) {
      // Earlier native bridges can still select photos and documents.
      const code = (error as { code?: string })?.code
      if (code !== 'UNIMPLEMENTED' && code !== 'UNAVAILABLE') {
        throw error
      }
      return ['photos', 'files']
    }
  }
  return browserFileSources()
}

export async function selectLocalFiles(options: FilePickOptions = {}, signal?: AbortSignal, upload = false): Promise<File[]> {
  const normalized = pickerOptions(options)
  signal?.throwIfAborted()
  if (window.__TBOX_DESKTOP_PICKER__ && window.__TBOX_DESKTOP_KEY__) {
    return selectDesktopFiles(window.__TBOX_DESKTOP_KEY__, normalized, upload, signal)
  }
  if (!hasIosFilePicker()) {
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
  } catch (error) {
    const code = (error as { code?: string })?.code
    if (code === 'DEVICE_UNSUPPORTED') {
      throw SdkErrorCode.DEVICE_UNSUPPORTED()
    }
    if (code === 'DEVICE_PERMISSION_DENIED') {
      signal?.throwIfAborted()
      cameraPermissionHelp.value = true
      throw SdkErrorCode.DEVICE_PERMISSION_DENIED('请在系统设置中允许方舟使用相机')
    }
    throw error
  } finally {
    signal?.removeEventListener('abort', abort)
    await release()
  }
}

export const selectHostFiles = withPickerSources(
  (options: FilePickOptions, request: { signal: AbortSignal }) => selectLocalFiles(options, request.signal),
  hasIosFilePicker() ? localFileSources : undefined,
)
