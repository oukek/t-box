import { onBeforeUnmount, onMounted, watch } from 'vue'
import { recoverNativeCheckout } from '../../features/billing/pendingCheckout'
import { startChat, stopChat } from '../../features/chat/chatStore'
import { initializeWechatLogin } from '../../features/identity/wechatLogin'
import { startPush } from '../../features/notifications/push'
import { startNotificationSync } from '../../features/notifications/store'
import { closeApplicationRuntimes } from '../app-runtime/bridge'
import { startCatalogSync } from '../app-runtime/catalogSync'
import { clearApplicationBindings } from '../app-runtime/resourceBindings'
import { startNativeRuntime } from '../native-runtime/lifecycle'
import { startNavigation } from '../navigation'
import { identity } from '../session'
import { observeViewport } from '../viewport'

export function useHostLifecycle() {
  const stopCatalogSync = startCatalogSync()
  const stopNativeRuntime = startNativeRuntime()
  const stopNotifications = startNotificationSync()
  const stopPush = startPush()
  let stopViewport: (() => void) | undefined
  watch(() => identity.user?.id, (id) => {
    stopChat()
    closeApplicationRuntimes()
    clearApplicationBindings()
    if (id) {
      startChat()
      void recoverNativeCheckout()
    }
  }, { immediate: true })

  onMounted(() => {
    startNavigation()
    void initializeWechatLogin()
    stopViewport = observeViewport()
  })
  onBeforeUnmount(() => {
    stopCatalogSync()
    stopNativeRuntime()
    stopPush()
    stopNotifications()
    stopChat()
    stopViewport?.()
  })
}
