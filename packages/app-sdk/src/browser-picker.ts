import type { FilePickOptions } from '@t-box/app-contracts'
import { SdkErrorCode } from './error-codes.js'

export function pickerOptions(options: FilePickOptions) {
  if (!options || typeof options !== 'object' || Array.isArray(options) ||
    Object.keys(options).some((key) => !['accept', 'source', 'sources', 'multiple'].includes(key)) ||
    (options.accept !== undefined && (typeof options.accept !== 'string' || options.accept.length > 500)) ||
    (options.source !== undefined && !['files', 'photos'].includes(options.source)) ||
    (options.sources !== undefined && (options.source !== undefined || !Array.isArray(options.sources) || !options.sources.length ||
      options.sources.some((source) => !['photos', 'camera', 'files'].includes(source)))) ||
      (options.multiple !== undefined && typeof options.multiple !== 'boolean')) {
    throw SdkErrorCode.INVALID_ARGUMENTS('文件选择参数无效')
  }
  const sources = options.sources && [...new Set(options.sources)]
  const imagesOnly = options.source === 'photos' || (sources && !sources.includes('files'))
  return { accept: options.accept || (imagesOnly ? 'image/*' : ''), multiple: !!options.multiple, source: options.source, ...(sources ? { sources } : {}) }
}

export function validateLocalSelection(files: File[], options: FilePickOptions) {
  if (files.length > (options.multiple ? 20 : 1) || files.some((file) => file.size > 32 * 1024 * 1024) ||
    files.reduce((total, file) => total + file.size, 0) > 100 * 1024 * 1024) {
    throw SdkErrorCode.FILE_SIZE('每次最多选择 20 个文件，每个不超过 32 MB，总量不超过 100 MB')
  }
  const accepted = (options.accept || '').toLowerCase().split(',').map((token) => token.trim()).filter(Boolean)
  for (const file of files) {
    const mime = file.type.toLowerCase()
    if (accepted.length && !accepted.some((token) => token.startsWith('.')
      ? file.name.toLowerCase().endsWith(token)
      : token.endsWith('/*') ? mime.startsWith(token.slice(0, -1)) : mime === token)) {
      throw SdkErrorCode.INVALID_ARGUMENTS('所选文件类型不符合要求：' + file.name)
    }
  }
  return files
}

let busy = false
/** Web uses the browser picker. Tauri's WKUIDelegate maps this control to NSOpenPanel. */
export function selectBrowserFiles(options: FilePickOptions, signal?: AbortSignal): Promise<File[]> {
  const { multiple, accept, sources } = pickerOptions(options)
  signal?.throwIfAborted()
  if (busy) {
    throw SdkErrorCode.FILE_PICKER_BUSY()
  }
  return new Promise((resolve, reject) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = multiple
    input.accept = accept
    if (sources?.length === 1 && sources[0] === 'camera') {
      input.capture = 'environment'
    }
    input.hidden = true
    const handlers = new AbortController()
    const finish = () => {
      busy = false
      input.onchange = null
      input.oncancel = null
      handlers.abort()
      input.remove()
    }
    const abort = () => {
      finish()
      reject(SdkErrorCode.REQUEST_CANCELLED())
    }
    input.onchange = () => {
      const files = Array.from(input.files || [])
      finish()
      try {
        resolve(validateLocalSelection(files, { accept, multiple }))
      } catch (error) {
        reject(error)
      }
    }
    input.oncancel = () => {
      finish()
      resolve([])
    }
    document.body.append(input)
    signal?.addEventListener('abort', abort, { once: true, signal: handlers.signal })
    busy = true
    try {
      if (typeof input.showPicker === 'function') {
        input.showPicker()
      } else {
        input.click()
      }
    } catch (error) {
      // Sandboxed WebViews may only expose selection through click().
      if (error instanceof DOMException && error.name === 'SecurityError') {
        input.click()
      } else {
        finish()
        reject(error)
      }
    }
  })
}
