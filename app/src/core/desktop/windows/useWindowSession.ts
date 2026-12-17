import type { AppWindow, createWindowWorkspace } from './windowWorkspace'
import { browserDevice } from '@t-box/app-sdk'
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { appCatalog } from '../../app-runtime/catalog'
import { getApplication, parseOpenAppArguments } from '../../applications'
import { clientKind } from '../../clientKind'
import { focusApplication, navigation, restoreAdditionalWindow } from '../../navigation'
import { identity } from '../../session'
import { desktopDevice } from '../../viewport'
import { bindRestoreWindows, invalidateWindowRestore } from './restorePoints'
import { readSession, writeSession } from './sessionJournal'
import { readWindowSession, snapshotWindows, windowBinding, windowSessionKeys } from './windowSession'

export function useWindowSession(workspace: ReturnType<typeof createWindowWorkspace>) {
  const { windows, activeWindow } = workspace
  const storageKey = ref('')
  let committed = Promise.resolve(false)
  const unbind = bindRestoreWindows((key) => windows.value.find((item) => item.key === key), async () => {
    await nextTick()
    return storageKey.value ? committed : false
  })
  const mounted = ref(false)
  const bindings = new WeakMap<AppWindow, string>()
  const bindingFor = (id: string) => windowBinding(appCatalog.entries.find((entry) => entry.release.appId === id))
  // A changed installation must never inherit the outgoing instance's document.
  function currentBinding(item: AppWindow) {
    const binding = bindingFor(item.appId)
    if (binding && !bindings.has(item)) {
      bindings.set(item, binding)
    }
    return bindings.get(item) === binding ? binding : undefined
  }

  // A crashed or suspended window may have no SDK listener when grants
  // change. Invalidate its in-memory checkpoint as well as the journal.
  watch([() => appCatalog.revision, () => appCatalog.verifiedAccount, () => appCatalog.stale], () => {
    if (appCatalog.stale || appCatalog.verifiedAccount !== identity.user?.id) {
      return
    }
    for (const item of windows.value) {
      if (bindings.has(item) && !currentBinding(item)) {
        invalidateWindowRestore(item.appId, item.key)
      }
    }
  }, { flush: 'sync' })

  function restore(raw: string | null) {
    const saved = readWindowSession(raw, bindingFor)
    const current = activeWindow.value
    workspace.spaces.value = saved.spaces
    workspace.currentSpace.value = saved.currentSpace
    for (const item of windows.value) {
      item.space = saved.windows.find((row) => row.key === item.key)?.space ?? saved.currentSpace
    }
    const desktop = navigation.screen === 'applications' && !navigation.assistantOpen
    let index = 0
    for (const row of saved.windows) {
      if (windows.value.some((item) => item.key === row.key)) {
        continue
      }
      try {
        const destination = parseOpenAppArguments({ appId: row.appId, params: row.params })
        const extra = row.appId !== row.key
        const title = extra ? `${getApplication(row.appId)?.name ?? row.appId} · ${++index}` : undefined
        if (title && !restoreAdditionalWindow(row.key, row.appId, title)) {
          continue
        }
        const item = workspace.enter(destination, navigation.revision, false, row.key, title)
        item.space = row.space
        item.layout = row.layout
        item.normal = row.normal
        item.display = row.display
        item.restoreParams = row.params
        item.checkpoint = row.checkpoint
        item.restoredSession = true
        bindings.set(item, row.binding)
      } catch { /* A retired route cannot prevent other applications from opening. */ }
    }
    const foreground = current ?? (desktop && windows.value.find((item) => item.key === saved.activeKey))
    if (foreground) {
      workspace.enter(foreground.destination, foreground.revision, false, foreground.key)
      if (!current) {
        focusApplication(foreground.destination, true, foreground.key)
      }
    } else {
      workspace.currentSpace.value = saved.currentSpace
      workspace.clearForeground()
    }
  }

  watch(() => identity.user?.id, () => {
    storageKey.value = ''
    committed = Promise.resolve(false)
  }, { flush: 'sync' })
  // Window sessions follow the device. Only desktop icon positions follow iPad orientation.
  watch([mounted, () => identity.ready, () => identity.user?.id, () => appCatalog.loading, () => appCatalog.revision, () => appCatalog.verifiedAccount], async (_, __, onCleanup) => {
    if (!mounted.value || !identity.ready || storageKey.value || appCatalog.loading) {
      return
    }
    const user = identity.user?.id
    if (user && appCatalog.verifiedAccount !== user && !appCatalog.stale) {
      return
    }
    if (!appCatalog.entries.length && (!user || appCatalog.verifiedAccount !== user)) {
      return
    }
    let cancelled = false
    onCleanup(() => {
      cancelled = true
    })
    const { key, legacyKeys } = windowSessionKeys(clientKind(), desktopDevice.value, browserDevice(navigator).ipad, user)
    const raw = await readSession(key, legacyKeys)
    if (cancelled || user !== identity.user?.id) {
      return
    }
    storageKey.value = key
    restore(raw)
  }, { flush: 'post' })
  // Post-flush captures the final stack after a close/focus pair. Never wait
  // for pagehide, which is not delivered when the operating system kills us.
  watch(() => storageKey.value && snapshotWindows(windows.value, activeWindow.value?.key, currentBinding, workspace.spaces.value, workspace.currentSpace.value), (value) => {
    if (value) {
      committed = writeSession(storageKey.value, value)
    }
  }, { flush: 'post' })
  watch([storageKey, activeWindow, () => navigation.revision, () => navigation.windowKey], () => {
    if (storageKey.value && activeWindow.value && history.state?.tboxWindow === activeWindow.value.key && history.state.tboxRestoreHash !== location.hash) {
      history.replaceState({ ...history.state, tboxRestoreHash: location.hash }, '', location.href)
    }
  }, { flush: 'post' })
  onMounted(() => {
    mounted.value = true
  })
  onBeforeUnmount(() => {
    unbind()
  })
}
