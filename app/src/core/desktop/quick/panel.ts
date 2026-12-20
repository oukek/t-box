import { ref } from 'vue'

interface QuickBridge { postMessage<T>(data: object): Promise<T> }
interface QuickHost {
  location: Pick<Location, 'protocol' | 'host'>
  __TBOX_DESKTOP_KEY__?: string
  webkit?: { messageHandlers?: { arkQuick?: QuickBridge } }
}
export function macQuickBridge(host: QuickHost) {
  const handler = host.webkit?.messageHandlers?.arkQuick
  return host.location.protocol === 'tauri:' && host.location.host === 'localhost' &&
    host.__TBOX_DESKTOP_KEY__ && typeof handler?.postMessage === 'function'
    ? handler
    : undefined
}
export const bridge = typeof window === 'undefined' ? undefined : macQuickBridge(window)
export interface QuickPanelState {
  key: string
  appId: string
  action: string
  title: string
  params: Record<string, string>
  revision: number
  focused: boolean
  fallback: boolean
  closing?: boolean
  document?: { width: number, height: number, remember: boolean }
}
export const quickPanels = ref<QuickPanelState[]>([])
export function panelFor(key: string) {
  return quickPanels.value.find((item) => item.key === key)
}
export function requestPanelClose(key: string) {
  if (panelFor(key)) {
    window.dispatchEvent(new CustomEvent('ark:quick-close', { detail: key }))
  }
}
