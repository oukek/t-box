import type { FilePickerSource, FilePickOptions } from '@t-box/app-contracts'
import { browserDevice } from './browser-device.js'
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

type Device = Pick<Navigator, 'userAgent' | 'platform' | 'maxTouchPoints'>

/** Browser capture is a picker hint. Never infer a camera from a narrow window or a touchscreen PC. */
export function browserFileSources(device: Device = navigator, input = document.createElement('input')): FilePickerSource[] {
  if (!('files' in input)) {
    return []
  }
  if (browserDevice(device).audience === 'desktop') {
    return ['files']
  }
  return 'capture' in input ? ['camera', 'photos', 'files'] : ['photos', 'files']
}

function imageTypes(accept: string) {
  const tokens = accept.toLowerCase().split(',').map((type) => type.trim()).filter(Boolean)
  if (!tokens.length || tokens.includes('*/*')) {
    return ['image/*']
  }
  return tokens.filter((type) => type.startsWith('image/') || /^\.(?:jpe?g|png|webp|gif|heic|heif|avif|bmp|tiff?|svg|ico|dng)$/.test(type))
}

export function pickerSources(options: FilePickOptions, available: FilePickerSource[], native = false): FilePickerSource[] {
  const { sources, source, accept } = pickerOptions(options)
  const requested = sources ?? [source ?? 'files']
  const images = imageTypes(accept)
  // A desktop image picker substitutes for a library, never for a mandatory live capture.
  if (available.length === 1 && available[0] === 'files' && requested.includes('photos')) {
    return ['files']
  }
  return requested.filter((item) => {
    if (!available.includes(item)) {
      return false
    }
    if (item === 'files') {
      return true
    }
    if (item === 'photos') {
      return images.length > 0
    }
    return images.some((type) => ['image/*', 'image/jpeg', '.jpg', '.jpeg'].includes(type) || (native && ['image/png', '.png'].includes(type)))
  })
}

/** FileTrigger uses this synchronous path for browser gestures, including WKWebView on Mac. */
export function withPickerSources<T extends (...args: never[]) => unknown>(select: T, nativeSources?: () => Promise<FilePickerSource[]>) {
  return Object.assign(select, {
    pickerSources(options: FilePickOptions) {
      return nativeSources
        ? nativeSources().then((available) => pickerSources(options, available, true))
        : pickerSources(options, browserFileSources())
    },
  })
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
  const { multiple, accept, sources, source } = pickerOptions(options)
  signal?.throwIfAborted()
  const wantsImages = sources?.some((item) => item !== 'files') || source === 'photos'
  const choices = wantsImages ? pickerSources(options, browserFileSources()) : ['files']
  if (!choices.length) {
    throw SdkErrorCode.DEVICE_UNSUPPORTED('当前设备不支持所请求的文件来源')
  }
  const capture = choices.length === 1 && choices[0] === 'camera'
  const filter = choices.includes('files') ? accept : imageTypes(accept).join(',')
  if (busy) {
    throw SdkErrorCode.FILE_PICKER_BUSY()
  }
  return new Promise((resolve, reject) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = !capture && multiple
    input.accept = filter
    if (capture) {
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
        resolve(validateLocalSelection(files, { accept: filter, multiple: input.multiple }))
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
