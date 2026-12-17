import type { AppWindow } from './windowWorkspace'
import { computed, watch } from 'vue'
import { prepareApplicationForClose } from '../../app-runtime/bridge'
import { onApplicationsRemoved } from '../../app-runtime/catalog'
import { abandonOpenWith } from '../../app-runtime/incomingShares'
import { applicationWindowTitle, focusApplication, forgetApplicationWindow, navigateTab, navigation, openApplication, resetApplicationWindows } from '../../navigation'
import { identity } from '../../session'
import { hasWindowBar } from '../../viewport'
import { useWindowSession } from './useWindowSession'
import { createWindowWorkspace } from './windowWorkspace'

export function useDesktopWindows() {
  const workspace = createWindowWorkspace()
  const { windows, activeWindow, spaces, currentSpace, localWindows } = workspace
  const activeId = computed(() => activeWindow.value?.appId)
  const activeKey = computed(() => activeWindow.value?.key)
  const onDesktop = computed(() => ['application', 'applications'].includes(navigation.screen))
  watch([() => navigation.screen, () => navigation.application, () => navigation.revision, () => identity.user?.id, () => navigation.windowKey], ([screen, destination, revision, account, key], previous) => {
    if (previous.length && previous[3] !== account) {
      workspace.reset()
      resetApplicationWindows()
      if (previous[3] && screen === 'application') {
        navigateTab('applications', true)
        return
      }
    }
    if (screen === 'application' && destination) {
      workspace.enter(destination, revision, destination.params?.incomingShare === '1' && revision !== previous[2], key, key && applicationWindowTitle(key))
    } else {
      workspace.clearForeground()
    }
  }, { immediate: true })

  useWindowSession(workspace)

  const visibleWindows = computed(() => new Set(localWindows.value.filter((item) => (
    onDesktop.value && !!activeWindow.value && item.display === 'visible' && (hasWindowBar.value || item.id === activeWindow.value.id)
  )).map((item) => item.id)))

  function activateWindow(item: AppWindow, replace = false) {
    if (item.key !== navigation.windowKey || navigation.screen !== 'application') {
      focusApplication(item.destination, replace, item.key)
    }
  }
  function activateFromStack(item: AppWindow) {
    // WebKit can restore focus to the old iframe while the overview is closing,
    // before the stack has rendered the newly selected workspace.
    if (activeKey.value === navigation.windowKey && visibleWindows.value.has(item.id)) {
      activateWindow(item)
    }
  }
  function openPinnedApplication(appId: string) {
    const existing = windows.value.filter((item) => item.appId === appId).sort((a, b) => b.order - a.order)[0]
    if (existing) {
      activateWindow(existing)
    } else {
      void openApplication({ appId })
    }
  }
  function activatePreviousWindow() {
    const next = workspace.latestVisible()
    if (next) {
      activateWindow(next, true)
    } else {
      navigateTab('applications', true)
    }
  }
  function switchSpace(id: number) {
    if (workspace.selectSpace(id)) {
      activatePreviousWindow()
    }
  }
  function moveToSpace(item: AppWindow, target: number) {
    const active = item === activeWindow.value
    if (workspace.move(item, target) && active) {
      activatePreviousWindow()
    }
  }
  function removeSpace(id: number) {
    const active = id === currentSpace.value
    if (workspace.removeEmptySpace(id) && active) {
      activatePreviousWindow()
    }
  }
  function toggleDesktop() {
    if (activeWindow.value) {
      navigateTab('applications')
    } else {
      const next = workspace.latestVisible()
      if (next) {
        activateWindow(next)
      }
    }
  }
  function minimizeWindow(item: AppWindow) {
    const active = activeWindow.value?.id === item.id
    workspace.hide(item)
    if (active) {
      activatePreviousWindow()
    }
  }
  function removeWindows(items: AppWindow[]) {
    const restore = items.some((item) => item.id === activeWindow.value?.id)
    for (const item of items) {
      abandonOpenWith(item.appId, item.key)
      forgetApplicationWindow(item.key)
      workspace.remove(item)
    }
    if (restore) {
      activatePreviousWindow()
    }
  }

  onApplicationsRemoved((removed) => {
    removeWindows(windows.value.filter((item) => removed.has(item.appId)))
  })

  async function closeWindow(item: AppWindow) {
    if (item.closing) {
      return
    }
    const revision = item.revision
    item.closing = true
    item.closeError = ''
    try {
      await prepareApplicationForClose(item.key)
      if (windows.value.includes(item) && item.revision === revision) {
        removeWindows([item])
      }
    } catch (error) {
      if (windows.value.includes(item) && item.revision === revision) {
        item.closeError = (error as { code?: string })?.code === 'APP_RUNTIME_EXPIRED'
          ? '应用已重新加载，请重新关闭窗口。'
          : '请先在应用内保存或结束编辑，再关闭应用。'
        if (onDesktop.value) {
          activateWindow(item)
        }
      }
    } finally {
      item.closing = false
    }
  }
  return {
    windows,
    spaces,
    currentSpace,
    localWindows,
    createSpace: workspace.createSpace,
    switchSpace,
    moveToSpace,
    removeSpace,
    activeId,
    activeKey,
    onDesktop,
    visibleWindows,
    activateWindow,
    activateFromStack,
    openPinnedApplication,
    minimizeWindow,
    closeWindow,
    toggleDesktop,
  }
}
