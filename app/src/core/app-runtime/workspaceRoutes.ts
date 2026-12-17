import { Capacitor } from '@capacitor/core'
import { SdkErrorCode } from '@t-box/app-sdk'
import { canShareData } from '../native-runtime/browserCapabilities'

type SavePicker = (options: { suggestedName: string }) => Promise<FileSystemFileHandle>
export function fileRoutes(file: File, native: boolean, browser: Pick<Navigator, 'share' | 'canShare'>, picker?: SavePicker, download = true) {
  return {
    save: native ? 'native' : picker ? 'picker' : download ? 'download' : null,
    share: native ? 'native' : canShareData(browser, { files: [file] }) ? 'web' : null,
  } as const
}

export function currentFileRoutes(file: File) {
  const native = !!window.__TBOX_DESKTOP_KEY__ || (Capacitor.getPlatform() === 'ios' && Capacitor.isPluginAvailable('TBoxFilePicker'))
  const picker = (window as Window & { showSaveFilePicker?: SavePicker }).showSaveFilePicker
  return fileRoutes(file, native, navigator, typeof picker === 'function' ? picker : undefined, 'download' in HTMLAnchorElement.prototype && typeof URL.createObjectURL === 'function')
}

export async function exportWorkspaceFile(file: File, operation: 'save' | 'share', signal: AbortSignal, check: () => void) {
  check()
  const route = currentFileRoutes(file)[operation]
  if (route === 'native') {
    const { exportNativeFile } = await import('./exportNativeFile')
    check()
    return exportNativeFile(file, operation, signal)
  }
  if (route === 'web') {
    await navigator.share({ files: [file] })
  } else if (route === 'picker') {
    const handle = await (window as Window & { showSaveFilePicker?: SavePicker }).showSaveFilePicker!({ suggestedName: file.name })
    check()
    const stream = await handle.createWritable()
    try {
      check()
      await stream.write(file)
      check()
      await stream.close()
    } catch (error) {
      await stream.abort().catch(() => {})
      throw error
    }
  } else if (route === 'download') {
    const link = document.createElement('a')
    const href = URL.createObjectURL(file)
    link.href = href
    link.download = file.name
    try {
      link.click()
    } finally {
      setTimeout(() => URL.revokeObjectURL(href), 60000)
    }
  } else {
    throw SdkErrorCode.DEVICE_UNSUPPORTED('当前环境不支持此操作')
  }
  return true
}

export function clipboardRoutes(clipboard: Partial<Clipboard> | undefined, item: typeof ClipboardItem | undefined, legacyCopy: boolean) {
  return {
    read: typeof clipboard?.read === 'function' ? 'items' : typeof clipboard?.readText === 'function' ? 'text' : null,
    text: typeof clipboard?.writeText === 'function' || legacyCopy,
    png: typeof clipboard?.write === 'function' && !!item && (!item.supports || item.supports('image/png')),
  } as const
}
