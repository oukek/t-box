import type { AppWindow } from '../windows/windowWorkspace'
import type { Entry, Preferences } from './model'
import { computed, onScopeDispose, ref, watch } from 'vue'
import { prepareApplicationForClose } from '../../app-runtime/bridge'
import { appCatalog, isInstalled } from '../../app-runtime/catalog'
import { hostCompatible, isDiscoverable } from '../../app-runtime/entryPoints'
import { applications } from '../../applications'
import { dockStatus } from '../../dock/status'
import { identity } from '../../session'
import { entries, formatKey, readPreferences, visibleEntry } from './model'
import { bridge, panel } from './panel'

export function useQuickCenter(windows: () => AppWindow[], launch: (appId: string) => void) {
  const settings = ref(false)
  const notice = ref('')
  const startup = ref('')
  const checking = ref(false)
  const prefs = ref<Preferences>(readPreferences(null))
  const failures = ref<string[]>([])
  const owner = computed(() => identity.user ? 'user:' + identity.user.id : 'guest')
  const storageKey = computed(() => 'ark.mac.quick.v1:' + owner.value)
  const scope = ref('')
  const rows = computed(() => entries(applications.value.filter(({ id }) =>
    isInstalled(id) && hostCompatible(id) && isDiscoverable(id)), !!identity.user, (id) => appCatalog.entries.find((entry) => entry.release.appId === id)?.installation?.grants ?? []))
  const pins = computed(() => prefs.value.pins ?? [
    ...rows.value.filter((row) => row.action).map((row) => row.id),
    ...rows.value.filter((row) => row.appId && !row.action).slice(0, 5).map((row) => row.id),
  ])
  const ordered = computed(() => [...rows.value].sort((a, b) => {
    const rank = (id: string) => pins.value.includes(id) ? pins.value.indexOf(id) : Infinity
    return rank(a.id) - rank(b.id)
  }))
  const payload = computed(() => {
    const keys: Record<string, string> = {}
    const menu = { ...prefs.value.menu }
    for (const row of ordered.value) {
      const key = prefs.value.keys[row.id]
      if (key && (row.id !== 'menu' || prefs.value.enabled)) {
        keys[row.id] = key
      }
    }
    const items = ordered.value.filter((row) => visibleEntry(row, menu)).map((row) => {
      const status = dockStatus(windows().filter((item) => item.appId === row.appId).sort((a, b) => b.order - a.order))
      return { id: row.id, title: row.title, icon: row.icon, detail: row.action
        ? ''
        : [
            menu.unread && status.unread ? status.unread + ' 条未读' : '',
            menu.progress && status.detail,
          ].filter(Boolean).join('，'), pinned: pins.value.includes(row.id), shortcut: menu.shortcuts ? formatKey(keys[row.id]) : '' }
    })
    return { method: 'sync', scope: scope.value, enabled: prefs.value.enabled, keys, menu, rows: items }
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
  window.addEventListener('focus', refreshStartup)
  function configure() {
    settings.value = true
    void loginItem()
  }
  async function close(key: string) {
    if (panel.value?.key !== key) {
      return
    }
    try {
      await prepareApplicationForClose(key)
      if (panel.value?.key === key) {
        panel.value = undefined
      }
    } catch {
      if (panel.value?.key === key && panel.value.fallback) {
        notice.value = '请先保存或取消当前编辑'
      } else if (panel.value?.key === key) {
        void bridge?.postMessage({ method: 'blocked' })
      }
    }
  }
  function run(row: Entry) {
    if (!row.appId || !isInstalled(row.appId) || !hostCompatible(row.appId)) {
      return
    }
    settings.value = false
    if (!row.action) {
      launch(row.appId)
      return
    }
    if (panel.value) {
      void bridge?.postMessage({ method: panel.value.fallback ? 'show' : 'raise' })
      if (panel.value.appId !== row.appId || panel.value.action !== row.action) {
        void bridge?.postMessage({ method: 'blocked' })
      }
      return
    }
    panel.value = { key: crypto.randomUUID(), appId: row.appId, action: row.action, title: row.title, params: { quickAction: row.action }, revision: 1, focused: true, fallback: false }
  }
  const host = window as Window & { __arkQuick?: (source: string, id: string, token: string) => void }
  host.__arkQuick = (source, id, token) => {
    if (source !== scope.value || !identity.ready) {
      return
    }
    if (id === 'configure') {
      configure()
    } else if (id === 'close') {
      void close(token)
    } else if (id === 'focus' || id === 'blur') {
      if (panel.value?.key === token) {
        panel.value.focused = id === 'focus'
      }
    } else {
      const row = rows.value.find((item) => item.id === id)
      if (row) {
        run(row)
      }
    }
  }
  watch([owner, () => identity.ready], () => {
    panel.value = undefined
    settings.value = false
    pending = undefined
    notice.value = ''
    failures.value = []
    scope.value = identity.ready ? crypto.randomUUID() : ''
    prefs.value = readPreferences(localStorage.getItem(storageKey.value))
    void bridge?.postMessage({ method: 'reset' })
  }, { immediate: true, flush: 'sync' })
  watch([rows, () => appCatalog.verifiedAccount], () => {
    const current = panel.value
    if (current && !rows.value.some((row) => row.appId === current.appId && row.action === current.action)) {
      panel.value = undefined
    }
    if (!appCatalog.stale && appCatalog.verifiedAccount === identity.user?.id && identity.user) {
      for (const id of Object.keys(prefs.value.keys)) {
        if (!rows.value.some((row) => row.id === id)) {
          delete prefs.value.keys[id]
        }
      }
    }
  })
  const onClose = (event: Event) => void close((event as CustomEvent<string>).detail)
  window.addEventListener('ark:quick-close', onClose)
  window.addEventListener('ark:quick-settings', configure)
  onScopeDispose(() => {
    window.removeEventListener('focus', refreshStartup)
    delete host.__arkQuick
    window.removeEventListener('ark:quick-close', onClose)
    window.removeEventListener('ark:quick-settings', configure)
    void bridge?.postMessage({ method: 'reset' })
  })
  return { prefs, pins, ordered, settings, notice, failures, startup, checking, loginItem, bind }
}
