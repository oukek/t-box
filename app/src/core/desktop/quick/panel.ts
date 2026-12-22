import { ref, shallowRef } from 'vue'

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
// Only expose the fixed native destination advertised by this Mac host.
// Closures held across account changes must not open a new owner's tools.
export const macPermissions = shallowRef<() => Promise<boolean>>()
export function syncMacPermissions(scope: string, commands: readonly { id: string }[], handler = bridge) {
  if (!scope || !handler || !commands.some((row) => row.id === 'machine:permissions')) {
    macPermissions.value = undefined
    return
  }
  const open = async () => {
    if (macPermissions.value !== open) {
      return false
    }
    const shown = await handler.postMessage<boolean>({ method: 'macPermissions', scope })
    return shown === true && macPermissions.value === open
  }
  macPermissions.value = open
}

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
