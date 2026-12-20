import type { AppClient, ApplicationContext } from '@t-box/app-sdk'
import type { Board, BoardEntry, Paper } from '@t-box/whiteboard-contracts'
import type { Change, LocalEntry } from './local'
import { isColor } from '@t-box/whiteboard-contracts'
import { computed, reactive, ref, shallowRef } from 'vue'
import { emptyBoard, uuid } from '../drawing/document'
import { behind, Library } from './library'

export interface Card extends BoardEntry {
  local?: LocalEntry
  account?: BoardEntry
}
export interface Preference {
  background: string
  paper: Paper
  resume: boolean
  accountDefault: boolean
}
export function reason(e: unknown, fallback: string) {
  const code = (e as { code?: string })?.code ?? ''
  if (code.endsWith('APP_UPDATE_REQUIRED')) {
    return '请联网更新应用后重新打开画板'
  }
  if (code.endsWith('DATABASE_QUOTA')) {
    return '本机画板空间不足，请先导出原稿'
  }
  if (code.endsWith('BOARD_CONFLICT')) {
    return '这张画板已在别处更新，本次修改没有覆盖原版本'
  }
  if (code.includes('BOARD_') && e instanceof Error) {
    return e.message
  }
  return fallback
}
export function createWorkspace(
  client: AppClient,
  context: ApplicationContext,
  notify: (message: string) => void,
) {
  const library = new Library(client, context)
  const start = shallowRef<Board>()
  const current = shallowRef<LocalEntry>()
  const sources = shallowRef<Record<string, string>>({})
  const locals = shallowRef<LocalEntry[]>([])
  const accounts = shallowRef<BoardEntry[]>([])
  const prefs = reactive<Preference>({ background: '#ffffff', paper: 'plain', resume: false, accountDefault: false })
  const mac = ref(false)
  const ai = ref(false)
  const loading = ref(true)
  const saving = ref(0)
  const loadingFailed = ref(false)
  const localError = ref('')
  const remoteError = ref('')
  const conflict = ref<'local' | 'cloud' | ''>('')
  const active = ref(0)
  const sending = reactive(new Set<string>())
  const cards = computed(() => {
    const list = new Map<string, Card>()
    for (const entry of accounts.value) {
      list.set(entry.id, { ...entry, account: entry })
    }
    for (const local of locals.value) {
      const account = list.get(local.id)?.account
      const latest =
        account && !behind(local) && local.remote !== undefined && account.revision > local.remote
          ? account
          : local
      list.set(local.id, { ...latest, local, account })
    }
    return [...list.values()].sort(
      (a, b) => Number(b.pinned) - Number(a.pinned) || b.updated.localeCompare(a.updated),
    )
  })
  const status = computed(() => {
    if (localError.value) {
      return '未存入本机'
    }
    if (saving.value) {
      return '正在保存…'
    }
    const c = current.value
    if (!c) {
      return '尚未保存'
    }
    if (c.remote === undefined) {
      return '仅本机'
    }
    if (sending.has(c.id)) {
      return '正在同步…'
    }
    return behind(c) ? '已存本机，待同步' : '已存入账号'
  })
  let disposed = false
  let loaded = 0
  let foreground = true
  let online = true
  let probe: AbortController | undefined
  let probeTimer: ReturnType<typeof setTimeout> | undefined
  let catalogJob: Promise<void> | undefined
  let latest: Board | undefined
  let writes = Promise.resolve()
  let refreshTimer: ReturnType<typeof setTimeout> | undefined
  let stopWatch: (() => void) | undefined
  const syncTimers = new Map<string, ReturnType<typeof setTimeout>>()
  function updateIndex(entry: LocalEntry) {
    const previous = locals.value.find((x) => x.id === entry.id)
    if (previous && previous.revision > entry.revision) {
      return
    }
    locals.value = [entry, ...locals.value.filter((x) => x.id !== entry.id)]
    if (
      entry.id === start.value?.id &&
      current.value?.revision === entry.revision
    ) {
      current.value = entry
    }
  }
  function stopProbe() {
    clearTimeout(probeTimer)
    probe?.abort()
    probe = undefined
  }
  async function check() {
    stopProbe()
    if (disposed || !online || !library.generationAllowed) {
      ai.value = false
      return
    }
    if (!foreground) {
      return
    }
    const task = new AbortController()
    probe = task
    const response = await client.api.invoke<{ available: boolean }>('eligibility', {}, { signal: task.signal }).catch(() => null)
    if (task.signal.aborted || disposed) {
      return
    }
    probe = undefined
    ai.value = response?.available === true
    // Other windows may consume or receive credit while this one stays open.
    // Never poll in the background or on devices without this capability.
    probeTimer = setTimeout(() => void check(), 30_000)
  }
  function activity(visible: boolean, reachable: boolean) {
    foreground = visible
    online = reachable
    if (!foreground || !online) {
      stopProbe()
    }
    if (!online) {
      ai.value = false
    }
  }
  async function refreshLocal() {
    const n = ++loaded
    const result = await library.local.entries()
    if (disposed || n !== loaded) {
      return
    }
    locals.value = result
    const same = result.find((x) => x.id === current.value?.id)
    // Never advance an open editor's base revision behind its back.
    if (same && same.revision === current.value?.revision) {
      current.value = same
    }
  }
  async function refreshCloud() {
    if (!online || disposed) {
      return
    }
    catalogJob ??= readCatalog().finally(() => {
      catalogJob = undefined
    })
    return catalogJob
  }
  async function readCatalog() {
    try {
      if (!await library.connect() || disposed) {
        return
      }
      const result = await library.catalog()
      if (!disposed) {
        accounts.value = result
      }
      loadingFailed.value = false
    } catch {
      loadingFailed.value = true
    }
  }
  async function sync(id: string, explicit = false) {
    clearTimeout(syncTimers.get(id))
    syncTimers.delete(id)
    if (!library.cloud || !online || disposed) {
      return
    }
    sending.add(id)
    try {
      const entry = await library.send(id)
      if (disposed) {
        return
      }
      updateIndex(entry)
      if (start.value?.id === id) {
        remoteError.value = ''
      }
      if (explicit) {
        notify('已存入账号画板库')
      }
    } catch (e) {
      if (disposed) {
        return
      }
      if (start.value?.id === id) {
        remoteError.value = reason(e, '已保存在本机，联网后会继续同步')
        if ((e as { code?: string })?.code?.endsWith('BOARD_CONFLICT')) {
          conflict.value = 'cloud'
        }
      }
      if (explicit) {
        notify(reason(e, '已保存在本机，联网后会继续同步'))
      }
    } finally {
      sending.delete(id)
    }
  }
  function schedule(entry: LocalEntry, now = false) {
    if (!library.cloud || !online || !behind(entry) || disposed) {
      return
    }
    clearTimeout(syncTimers.get(entry.id))
    syncTimers.set(
      entry.id,
      setTimeout(() => void sync(entry.id), now ? 0 : 2400),
    )
  }
  async function reload() {
    loading.value = true
    const cloud = refreshCloud()
    try {
      await refreshLocal()
      for (const entry of locals.value) {
        if (behind(entry)) {
          schedule(entry, true)
        }
      }
    } catch (e) {
      localError.value = context.capabilities.includes('database.request')
        ? reason(e, '无法读取本机画板，请检查存储权限')
        : '当前窗口无法在本机保存。可先导出原稿，再联网更新应用或检查存储权限。'
      notify(localError.value)
    } finally {
      loading.value = false
    }
    await cloud
  }
  async function preference(value: Preference) {
    await client.storage.set('preferences', value)
    Object.assign(prefs, value)
  }
  async function resume() {
    if (!online || !foreground || disposed) {
      return
    }
    const connected = await library.connect().catch(() => false)
    if (disposed || !connected || !online || !foreground) {
      return
    }
    const checked = check()
    for (const entry of locals.value) {
      schedule(entry, true)
    }
    await checked
  }
  async function boot() {
    void resume()
    if (context.platform === 'web') {
      void client.device.getCapabilities().then((value) => {
        if (!disposed) {
          mac.value = value.platform === 'macos'
        }
      }).catch(() => {})
    }
    const preferences = client.storage
      .get<Preference>('preferences')
      .then((value) => {
        if (value && isColor(value.background) && ['plain', 'dots', 'grid', 'lines'].includes(value.paper)) {
          Object.assign(prefs, { paper: value.paper, background: value.background, resume: !!value.resume, accountDefault: value.accountDefault === true })
        }
      })
      .catch(() => {})
    void library.local
      .watch(() => {
        clearTimeout(refreshTimer)
        refreshTimer = setTimeout(() => void refreshLocal().catch(() => {}), 260)
      })
      .then((stop) => {
        if (disposed) {
          stop()
        } else {
          stopWatch = stop
        }
      })
      .catch(() => {})
    void reload()
    await preferences
  }
  function show(board?: Board, entry?: LocalEntry, images: Record<string, string> = {}) {
    active.value++
    current.value = entry
    start.value = board
    latest = board
    sources.value = images
    localError.value = ''
    remoteError.value = ''
    conflict.value = ''
  }
  function save(board: Board, opts: Change = {}, manual = false) {
    if (disposed || board.id !== start.value?.id) {
      return Promise.resolve(false)
    }
    const session = active.value
    latest = board
    saving.value++
    const pending = writes
      .then(async () => {
        if (disposed || session !== active.value) {
          return false
        }
        const old = current.value
        if (!board.blocks.length && !old && !opts.label && !manual) {
          return true
        }
        try {
          const options = !old && prefs.accountDefault ? { ...opts, cloud: true } : opts
          const stored = await library.local.write(board, old?.revision ?? 0, options)
          if (disposed || session !== active.value) {
            return false
          }
          current.value = stored
          updateIndex(stored)
          localError.value = ''
          if (!old || opts.label) {
            void client.storage.set('last', stored.id).catch(() => {})
          }
          if (manual) {
            if (behind(stored) && library.cloud && online) {
              void sync(stored.id, true)
            } else {
              notify(opts.label ? '已保存命名版本' : '已保存到本机')
            }
          } else {
            schedule(stored)
          }
          return true
        } catch (e) {
          if (disposed || session !== active.value) {
            return false
          }
          const firstFailure = !localError.value
          localError.value = reason(e, '本机保存未完成，请重试或导出原稿')
          if ((e as { code?: string })?.code?.endsWith('BOARD_CONFLICT')) {
            conflict.value = 'local'
          }
          if (firstFailure || manual) {
            notify(localError.value)
          }
          return false
        }
      })
      .finally(() => saving.value--)
    writes = pending.then(() => {})
    return pending
  }
  async function finish() {
    await writes
    return !localError.value
  }
  async function copyBoard(doc: Board) {
    const board = { ...doc, id: uuid(), title: doc.title.slice(0, 72) + ' · 副本' }
    const entry = await library.local.write(board, 0)
    updateIndex(entry)
    return { board, entry }
  }
  async function recoverCopy() {
    await writes
    if (!latest) {
      return
    }
    const { board, entry } = await copyBoard(latest)
    // The former local branch is retained as an editable separate copy. Only
    // after success can the old head be replaced by the remote revision.
    if (conflict.value === 'cloud' && current.value) {
      const head = current.value
      try {
        const remote = await library.download(head.id, head.revision, true)
        updateIndex(remote.entry)
        await refreshCloud()
      } catch {
        // Do not mark an unresolved conflict as uploaded when the network drops.
        notify('副本已保存，原画板仍有冲突。联网后请重新打开原画板。')
      }
    }
    show(board, entry, sources.value)
  }
  function dispose() {
    disposed = true
    stopProbe()
    ai.value = false
    library.dispose()
    stopWatch?.()
    clearTimeout(refreshTimer)
    for (const timer of syncTimers.values()) {
      clearTimeout(timer)
    }
  }
  function blank() {
    return emptyBoard('未命名画板', prefs.background, prefs.paper)
  }
  return {
    library,
    start,
    current,
    sources,
    locals,
    accounts,
    prefs,
    mac,
    ai,
    loading,
    loadingFailed,
    saving,
    sending,
    cards,
    status,
    localError,
    remoteError,
    active,
    conflict,
    boot,
    resume,
    activity,
    check,
    preference,
    reload,
    refreshLocal,
    refreshCloud,
    save,
    sync,
    schedule,
    show,
    finish,
    copyBoard,
    recoverCopy,
    dispose,
    blank,
  }
}
