import type { AppWindow } from '../windows/windowWorkspace'
import type { DocumentSize } from './documentSize'
import type { Entry, Preferences } from './model'
import { computed, onScopeDispose, ref, watch } from 'vue'
import { captureTranslation } from '../../../applications/captureTranslation'
import { artworkFor, previewFor } from '../../../applications/quickPreviews'
import { applicationModules } from '../../../applications/registry'
import { prepareApplicationForClose } from '../../app-runtime/bridge'
import { appCatalog, isInstalled } from '../../app-runtime/catalog'
import { hostCompatible, isDiscoverable } from '../../app-runtime/entryPoints'
import { applications } from '../../applications'
import { dockStatus } from '../../dock/status'
import { openApplication } from '../../navigation'
import { request } from '../../network'
import { createPanelSession } from '../../search-panels/session'
import { currentPanelSource, panelSources } from '../../search-panels/sources'
import { identity } from '../../session'
import { currentSearchApplication, resolveSearchResult, searchApplications } from '../applicationSearch'
import { menuBarCatalog, resolveMenuBar } from './menuBar'
import { entries, fillDefaultKeys, formatKey, readPreferences, visibleEntry } from './model'
import { bridge, panelFor, quickPanels } from './panel'
import { panelEntry } from './panelEntry'
import { quickQueries } from './query'

export function useQuickCenter(windows: () => AppWindow[], launch: (appId: string) => void) {
  const settings = ref(false)
  const tab = ref<'通用' | '菜单栏' | '弹窗内容' | '全局快捷键'>('通用')
  const notice = ref('')
  const startup = ref('')
  const checking = ref(false)
  const prefs = ref<Preferences>(readPreferences(null))
  const failures = ref<string[]>([])
  const owner = computed(() => identity.user ? 'user:' + identity.user.id : 'guest')
  const storageKey = computed(() => 'ark.mac.quick.v1:' + owner.value)
  const scope = ref('')
  const nativeCommands = ref<Entry[]>([])
  const documentFor = (appId?: string) => applicationModules.find((module) => module.manifest.id === appId)?.quickDocument
  const rows = computed(() => [...nativeCommands.value, ...entries(applications.value.filter(({ id }) =>
    isInstalled(id) && hostCompatible(id) && isDiscoverable(id)), !!identity.user, (id) => appCatalog.entries.find((entry) => entry.release.appId === id)?.installation?.grants ?? []).map((row) => {
    const hint = documentFor(row.appId)
    return hint && row.action === hint.action ? { ...row, defaultKey: hint.defaultKey } : row
  })])
  const documents = computed(() => rows.value.flatMap(({ appId, id, title, action }) => {
    const hint = documentFor(appId)
    return hint && action === hint.action ? [{ id, title, defaults: hint, size: prefs.value.sizes?.[id] }] : []
  }))
  function setSize(id: string, size?: DocumentSize) {
    if (!documents.value.some((row) => row.id === id)) {
      return
    }
    const sizes = { ...prefs.value.sizes }
    if (size) {
      sizes[id] = size
    } else {
      delete sizes[id]
    }
    prefs.value.sizes = sizes
    save()
  }
  const queries = quickQueries({
    entry: (id) => rows.value.find((row) => row.id === id),
    current: (result) => !!currentSearchApplication(result),
    search: searchApplications,
    resolve: resolveSearchResult,
    open: openApplication,
    preview: (appId, input) => previewFor(appId)?.render(input),
  })
  const pins = computed(() => prefs.value.pins ?? [
    ...rows.value.filter((row) => row.nativeMenu && (!!row.defaultKey || row.nativePanel)).map((row) => row.id),
    ...rows.value.filter((row) => row.action).map((row) => row.id),
    ...rows.value.filter((row) => row.appId && !row.action).slice(0, 5).map((row) => row.id),
  ])
  const ordered = computed(() => [...rows.value].sort((a, b) => {
    const rank = (id: string) => pins.value.includes(id) ? pins.value.indexOf(id) : Infinity
    return rank(a.id) - rank(b.id)
  }))
  const today = ref(new Date())
  const dayChanged = () => {
    today.value = new Date()
  }
  window.addEventListener('ark:day-changed', dayChanged)
  const hasMenuPanels = computed(() => nativeCommands.value.some((row) => row.id === 'launcher' && row.menuPanels === true))
  const menuCatalog = computed(() => menuBarCatalog(panelSources.value, nativeCommands.value))
  const payload = computed(() => {
    const keys: Record<string, string> = {}
    const menu = { ...prefs.value.menu }
    for (const row of ordered.value) {
      const key = prefs.value.keys[row.id]
      if (key && (row.id !== 'menu' || prefs.value.enabled)) {
        keys[row.id] = key
      }
    }
    const items = ordered.value.filter((row) => row.appId || row.nativeMenu).map((row) => {
      if (row.nativeMenu) {
        return { id: row.id, title: row.title, detail: '', pinned: pins.value.includes(row.id), shortcut: menu.shortcuts ? formatKey(keys[row.id]) : '' }
      }
      const status = dockStatus(windows().filter((item) => item.appId === row.appId).sort((a, b) => b.order - a.order))
      const source = panelSources.value.find((source) => source.appId === row.appId)
      const { input, previewId } = panelEntry(row, rows.value, source, previewFor(row.appId!)?.prefix)
      return { id: row.id, title: row.title, icon: artworkFor(row.appId!, today.value, row.iconVariant) ?? row.icon, iconVariant: row.iconVariant, input, previewId, detail: row.action
        ? ''
        : [
            menu.unread && status.unread ? status.unread + ' 条未读' : '',
            menu.progress && status.detail,
          ].filter(Boolean).join('，'), pinned: pins.value.includes(row.id), shortcut: menu.shortcuts ? formatKey(keys[row.id]) : '' }
    })
    const visible = new Set(ordered.value.filter((row) => visibleEntry(row, menu)).map((row) => row.id))
    return {
      method: 'sync',
      owner: owner.value,
      revision: appCatalog.revision,
      scope: scope.value,
      enabled: prefs.value.enabled,
      dockVisible: !!prefs.value.dockVisible,
      commandsReady: nativeCommands.value.some((row) => row.id === 'launcher'),
      keys,
      menu,
      menuBar: resolveMenuBar(menuCatalog.value, prefs.value.menuBar),
      rows: items.filter((row) => visible.has(row.id)),
      additional: items.filter((row) => !visible.has(row.id)),
    }
  })
  let serial = 0
  let pending: { id: string, old?: string } | undefined
  function save() {
    localStorage.setItem(storageKey.value, JSON.stringify(prefs.value))
  }
  function bind(id: string, key: string) {
    if (key && Object.entries(prefs.value.keys).some(([other, value]) => other !== id && value === key)) {
      notice.value = '该组合键已分配给其他操作'
      return
    }
    if (key && !prefs.value.keys[id] && Object.keys(prefs.value.keys).length >= 64) {
      notice.value = '最多可配置 64 个全局快捷键'
      return
    }
    if (prefs.value.keys[id] === key) {
      return
    }
    pending = { id, old: prefs.value.keys[id] }
    if (key) {
      prefs.value.keys[id] = key
    } else {
      delete prefs.value.keys[id]
    }
  }
  watch(payload, async (data) => {
    if (!data.scope || !bridge) {
      return
    }
    const ticket = ++serial
    try {
      const failed = await bridge.postMessage<string[]>(JSON.parse(JSON.stringify(data)))
      if (ticket !== serial || scope.value !== data.scope) {
        return
      }
      failures.value = failed
      const change = pending
      pending = undefined
      if (change && failed.includes(change.id)) {
        if (change.old) {
          prefs.value.keys[change.id] = change.old
        } else {
          delete prefs.value.keys[change.id]
        }
        notice.value = '系统或其他软件已占用这个组合键，请换一个'
      }
      if (change && !failed.includes(change.id) && rows.value.some((row) => row.id === change.id && row.defaultKey)) {
        const disabled = new Set(prefs.value.unbound)
        if (prefs.value.keys[change.id]) {
          disabled.delete(change.id)
        } else {
          disabled.add(change.id)
        }
        prefs.value.unbound = [...disabled]
      }
      save()
    } catch {
      if (ticket === serial) {
        notice.value = '快捷中心配置未能保存，请重试'
      }
    }
  })
  async function loginItem(enabled?: boolean) {
    if (checking.value) {
      return
    }
    checking.value = true
    try {
      startup.value = await bridge!.postMessage<string>({ method: 'startup', ...(enabled === undefined ? {} : { enabled }) })
    } catch {
      notice.value = '无法访问登录项，请检查系统设置'
    } finally {
      checking.value = false
    }
  }
  function refreshStartup() {
    if (settings.value) {
      void loginItem()
    }
  }
  async function openMacTools() {
    const current = scope.value
    try {
      const opened = await bridge?.postMessage<boolean>({ method: 'macTools', scope: current })
      if (opened && current === scope.value) {
        settings.value = false
      }
    } catch {
      if (current === scope.value) {
        notice.value = '暂时无法打开 Mac 工具，请稍后再试'
      }
    }
  }
  async function captureSettings() {
    const current = scope.value
    try {
      const opened = await bridge?.postMessage<boolean>({ method: 'captureSettings', scope: current })
      if (!opened && current === scope.value) {
        notice.value = '请先完成正在进行的截图或录屏'
      }
    } catch {
      if (current === scope.value) {
        notice.value = '暂时无法打开截图与录屏设置，请稍后再试'
      }
    }
  }
  window.addEventListener('focus', refreshStartup)
  function configure() {
    tab.value = '通用'
    settings.value = true
    void loginItem()
  }
  function close(key: string) {
    const panel = panelFor(key)
    if (!panel || panel.closing) {
      return
    }
    const release = () => {
      quickPanels.value = quickPanels.value.filter((item) => item.key !== key)
    }
    if (panel.document && !panel.fallback) {
      // The native window is already gone. Keep the SDK channel briefly for
      // the last pointer-up commit. Account or permission changes tear it down immediately.
      panel.closing = true
      panel.focused = false
      const deadline = setTimeout(release, 2400)
      void prepareApplicationForClose(key).then(() => {
        clearTimeout(deadline)
        release()
      }).catch(() => {
        // Only report failures in the session that initiated the close.
        if (panelFor(key)?.closing) {
          notice.value = '快捷窗口的最后一次修改未能保存，请从应用中核对本机记录。'
        }
      })
    } else {
      release()
    }
  }
  function run(row: Entry, input?: string, params?: Record<string, string>) {
    if (!row.appId || !isInstalled(row.appId) || !hostCompatible(row.appId)) {
      return
    }
    settings.value = false
    if (!row.action) {
      launch(row.appId)
      return
    }
    const hint = documentFor(row.appId)
    const current = quickPanels.value.find((item) => !item.closing && (hint ? item.appId === row.appId : !item.document))
    const destination = { ...params, quickAction: row.action, ...(row.input && input && { quickInput: input }) }
    if (current) {
      const toggle = hint && row.action === hint.action && !params && !input
      void bridge?.postMessage({ method: current.fallback ? 'show' : toggle ? 'togglePanel' : 'raise', token: current.key })
      if (hint && !toggle) {
        current.params = destination
        current.revision++
      } else if (!hint && (input || current.appId !== row.appId || current.action !== row.action)) {
        void bridge?.postMessage({ method: 'blocked', token: current.key })
      }
      return
    }
    for (const other of quickPanels.value) {
      other.focused = false
    }
    const size = hint && prefs.value.sizes?.['action:' + row.appId + ':' + hint.action]
    quickPanels.value.push({
      key: crypto.randomUUID(),
      appId: row.appId,
      action: row.action,
      title: row.title,
      params: destination,
      revision: 1,
      focused: true,
      fallback: false,
      ...(hint && { document: { width: size?.width ?? hint.width, height: size?.height ?? hint.height, remember: !size } }),
    })
  }
  const createSurface = (surface: 'menu' | 'search') => createPanelSession({
    surface,
    current: (source) => !!scope.value && currentPanelSource(source),
    invalidate() {
      void bridge?.postMessage({ method: 'refreshPanel', surface, scope: scope.value }).catch(() => {})
    },
    saveFailed() {
      void bridge?.postMessage({ method: 'panelSaveFailed', surface, scope: scope.value }).catch(() => {})
    },
    async open(appId, params, quick) {
      const row = rows.value.find((entry) => entry.appId === appId && entry.input)
      if (quick && row) {
        run(row, undefined, params)
      } else {
        await openApplication({ appId, params })
        await bridge?.postMessage({ method: 'show' })
      }
    },
    // AppKit writes the pasteboard inside the user gesture before acknowledging the action.
    async copy() {
      throw new DOMException('未收到系统剪贴板确认', 'NotAllowedError')
    },
  })
  const searchPanel = createSurface('search')
  const menuPanel = createSurface('menu')
  watch(panelSources, menuPanel.discardStaleSource, { flush: 'sync' })
  watch(panelSources, searchPanel.discardStaleSource, { flush: 'sync' })
  const translation = captureTranslation(request, () => !!identity.user && !!identity.token && !!scope.value)
  const host = window as Window & {
    __arkQuick?: (source: string, id: string, token: string, input?: string) => void
    __arkQuery?: (source: string, method: string, id: string, term: string) => unknown
  }
  host.__arkQuery = (source, method, id, term) => {
    if (!source || source !== scope.value || !identity.ready) {
      return false
    }
    switch (method) {
      case 'captureTranslation': return translation.run(id, term)
      case 'cancelTranslation':
        translation.clear(id)
        return true
      case 'menuPanel': {
        const source = panelSources.value.find((item) => item.panelId === id)
        return source && menuCatalog.value.panels.some((item) => item.id === id) && menuPanel.render(source, term)
      }
      case 'menuPanelAction': {
        const action = JSON.parse(term) as { id: string, fields: unknown, copied?: boolean }
        return menuPanel.invoke(id, action.id, action.fields, action.copied === true)
      }
      case 'menuPanelCancel':
        menuPanel.clear()
        return true
      case 'panel': {
        const source = panelSources.value.find((item) => item.panelId === id)
        return source && searchPanel.render(source, term)
      }
      case 'panelAction': {
        const action = JSON.parse(term) as { id: string, fields: unknown, copied?: boolean }
        return searchPanel.invoke(id, action.id, action.fields, action.copied === true)
      }
      case 'panelCancel':
        searchPanel.clear()
        return true
      case 'preview': return queries.preview(id, term)
      case 'search': return queries.search(id, term)
      case 'open': return queries.open(id)
      case 'cancel':
        queries.clear()
        return true
      default: return false
    }
  }
  host.__arkQuick = (source, id, token, input) => {
    if (!source || source !== scope.value || !identity.ready || (input !== undefined && (typeof input !== 'string' || input.length > 1024))) {
      return
    }
    if (id === 'configure' || id === 'configure-shortcuts') {
      configure()
      if (id === 'configure-shortcuts') {
        tab.value = '全局快捷键'
      }
    } else if (id === 'close') {
      close(token)
    } else if (id === 'focus' || id === 'blur') {
      for (const item of quickPanels.value) {
        if (item.key === token || id === 'focus') {
          item.focused = item.key === token && id === 'focus' && !item.closing
        }
      }
    } else {
      const row = rows.value.find((item) => item.id === id)
      if (row) {
        run(row, input)
      }
    }
  }
  watch(() => appCatalog.revision, () => {
    queries.clear()
  }, { flush: 'sync' })
  function resetScope() {
    translation.clear()
    queries.clear()
    searchPanel.clear()
    menuPanel.clear()
    nativeCommands.value = []
    quickPanels.value = []
    settings.value = false
    pending = undefined
    notice.value = ''
    failures.value = []
    scope.value = ''
    void bridge?.postMessage({ method: 'reset' })
  }
  watch([owner, () => identity.ready, () => identity.token], () => {
    resetScope()
    scope.value = identity.ready ? crypto.randomUUID() : ''
    prefs.value = readPreferences(localStorage.getItem(storageKey.value))
  }, { immediate: true, flush: 'sync' })
  watch([rows, () => appCatalog.verifiedAccount], () => {
    quickPanels.value = quickPanels.value.filter((current) =>
      rows.value.some((row) => row.appId === current.appId && row.action === current.action))
    if (nativeCommands.value.length) {
      fillDefaultKeys(prefs.value, rows.value)
    }
    if (!appCatalog.stale && appCatalog.verifiedAccount === identity.user?.id && identity.user) {
      for (const id of Object.keys(prefs.value.keys)) {
        if ((id.startsWith('app:') || id.startsWith('action:')) && !rows.value.some((row) => row.id === id)) {
          delete prefs.value.keys[id]
        }
      }
    }
  })
  // Older native clients only understand the original menu payload.
  let requestNumber = 0
  function loadCommands() {
    const ownerScope = scope.value
    const request = ++requestNumber
    if (!ownerScope) {
      return
    }
    void bridge?.postMessage<(Entry & { disabled?: boolean })[]>({ method: 'commands', scope: ownerScope }).then((commands) => {
      if (request === requestNumber && scope.value === ownerScope && Array.isArray(commands)) {
        nativeCommands.value = commands.filter((row) => !row.disabled)
        for (const id of Object.keys(prefs.value.keys)) {
          if (id.startsWith('plugin:') && !commands.some((item) => item.id === id)) {
            delete prefs.value.keys[id]
          }
        }
        fillDefaultKeys(prefs.value, rows.value)
      }
    }).catch(() => {})
  }
  watch(scope, loadCommands, { immediate: true })
  window.addEventListener('ark-account-leaving', resetScope)
  window.addEventListener('ark:commands-changed', loadCommands)
  const onClose = (event: Event) => close((event as CustomEvent<string>).detail)
  window.addEventListener('ark:quick-close', onClose)
  window.addEventListener('ark:quick-settings', configure)
  onScopeDispose(() => {
    window.removeEventListener('ark:day-changed', dayChanged)
    window.removeEventListener('focus', refreshStartup)
    window.removeEventListener('ark-account-leaving', resetScope)
    resetScope()
    delete host.__arkQuery
    delete host.__arkQuick
    window.removeEventListener('ark:commands-changed', loadCommands)
    window.removeEventListener('ark:quick-close', onClose)
    window.removeEventListener('ark:quick-settings', configure)
  })
  return { prefs, pins, documents, setSize, menuCatalog, hasMenuPanels, ordered, settings, tab, notice, failures, startup, checking, loginItem, captureSettings, openMacTools, bind }
}
