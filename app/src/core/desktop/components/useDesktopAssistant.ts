import { computed, onScopeDispose, ref, watch } from 'vue'
import { appCatalog } from '../../app-runtime/catalog'
import { closeAssistant, navigation, setApplicationInteractionsBlocked } from '../../navigation'
import { isNativeIos } from '../../platform'
import { identity } from '../../session'

export function useDesktopAssistant(isWebHost: boolean, desktopShell: boolean) {
  const assistantDock = ref<{ side: 'left' | 'right', width: number } | null>(null)
  const assistantDockStyle = computed(() => ({
    '--assistant-space-left': `${assistantDock.value?.side === 'left' ? assistantDock.value.width : 0}px`,
    '--assistant-space-right': `${assistantDock.value?.side === 'right' ? assistantDock.value.width : 0}px`,
  }))
  const assistantFullscreen = ref(false)
  watch(assistantFullscreen, setApplicationInteractionsBlocked, { flush: 'sync' })
  onScopeDispose(() => setApplicationInteractionsBlocked(false))
  watch(() => identity.user?.id, (_, previousId) => {
    if (previousId) {
      closeAssistant()
    }
  }, { flush: 'post' }) // Let the window workspace reset its route before closing the assistant history entry.
  const assistantPlatform = isNativeIos() ? 'ios' : isWebHost && !desktopShell ? 'web' : undefined
  // iOS 原生端固定隐藏 AI 助手，不受后台开关影响。
  const assistantHidden = computed(() => {
    return assistantPlatform === 'ios' || (assistantPlatform === 'web' && appCatalog.assistantHiddenWeb)
  })
  watch([assistantHidden, () => navigation.assistantOpen], ([hidden, open]) => {
    if (hidden) {
      assistantFullscreen.value = false
      assistantDock.value = null
      if (open) {
        closeAssistant()
      }
    }
  }, { immediate: true })

  const assistantAvailable = computed(() => (!assistantPlatform || appCatalog.assistantPolicyReady) && !assistantHidden.value)
  return { assistantDock, assistantDockStyle, assistantFullscreen, assistantAvailable }
}
