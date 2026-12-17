import type { AppClient } from '@t-box/app-sdk'
import type { Item, Saved } from '@t-box/notes-contracts'
import { validate } from '@t-box/notes-contracts'
import { reactive, ref } from 'vue'

interface Draft {
  item: Item
  revision: number
  attempt?: { item: Item, key: string }
}

export function notebook(client: AppClient, subject: string, documentWindow = false) {
  const records = reactive(new Map<string, Saved>())
  const errors = reactive(new Map<string, string>())
  const drafts = new Map<string, Draft>()
  const saving = reactive(new Set<string>())
  const purging = ref(false)
  const loading = ref(false)
  const loadError = ref('')
  const dirty = reactive(new Set<string>())
  // The library restores pending drafts. Additional windows manage only drafts they create.
  let restored = documentWindow
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const storageKey = 'notes.unsent.' + subject
  const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value))
  const storedVersions = new Map<string, string>()
  const pendingWrites = new Map<string, Promise<void>>()
  function persist(id: string) {
    const snapshot = drafts.get(id) ? copy(drafts.get(id)!) : undefined
    const write = (pendingWrites.get(id) ?? Promise.resolve()).catch(() => {}).then(async () => {
      const key = 'note.' + id
      const revision = storedVersions.get(id) ?? null
      if (snapshot) {
        const result = await client.drafts.save(key, snapshot, revision)
        storedVersions.set(id, result.revision)
      } else if (revision && await client.drafts.remove(key, revision)) {
        storedVersions.delete(id)
      }
    })
    pendingWrites.set(id, write)
    void write.catch((cause) => errors.set(id, cause instanceof Error ? cause.message : '本机草稿保存失败')).finally(() => {
      if (pendingWrites.get(id) === write) {
        pendingWrites.delete(id)
      }
    })
    return write
  }
  async function flush(id: string) {
    if (saving.has(id)) {
      return
    }
    clearTimeout(timers.get(id))
    timers.delete(id)
    saving.add(id)
    errors.delete(id)
    try {
      let draft = drafts.get(id)
      while (draft) {
        const attempt = draft.attempt ?? { item: copy(draft.item), key: crypto.randomUUID() }
        validate(attempt.item)
        draft.attempt = attempt
        await persist(id)
        const result = await client.api.invoke<{ revision: number, updated: string }>('save', { item: attempt.item, revision: draft.revision }, { idempotencyKey: attempt.key })
        draft.revision = result.revision
        draft.attempt = undefined
        if (JSON.stringify(draft.item) === JSON.stringify(attempt.item)) {
          records.set(id, { item: copy(draft.item), ...result })
          drafts.delete(id)
          dirty.delete(id)
        } else {
          records.get(id)!.revision = result.revision
        }
        await persist(id)
        draft = drafts.get(id)
      }
    } catch (e) {
      errors.set(id, e instanceof Error ? e.message : '保存失败，请重试')
    } finally {
      saving.delete(id)
    }
  }
  function edit(item: Item) {
    const id = item.id
    const revision = records.get(id)?.revision ?? 0
    const draft = drafts.get(id) ?? { item, revision }
    draft.item = copy(item)
    drafts.set(id, draft)
    records.set(id, { item, revision, updated: new Date().toISOString() })
    dirty.add(id)
    const saved = persist(id)
    clearTimeout(timers.get(id))
    timers.set(id, setTimeout(() => void flush(id), 450))
    return saved
  }
  async function load() {
    if (loading.value || purging.value) {
      return
    }
    loading.value = true
    loadError.value = ''
    try {
      if (!restored) {
        const saved = await client.drafts.list<Draft>()
        const pending = new Map<string, Draft>()
        try {
          for (const legacy of JSON.parse(sessionStorage.getItem(storageKey) ?? '[]')) {
            pending.set(legacy.item.id, legacy)
          }
        } catch { /* Ignore invalid legacy session drafts. */ }
        for (const entry of saved.filter((row) => row.key.startsWith('note.'))) {
          storedVersions.set(entry.value.item.id, entry.revision)
          pending.set(entry.value.item.id, entry.value)
        }
        for (const [id, draft] of pending) {
          drafts.set(id, draft)
          records.set(id, { item: draft.item, revision: draft.revision, updated: new Date().toISOString() })
          dirty.add(id)
          if (!storedVersions.has(id)) {
            await persist(id)
          }
        }
        try {
          sessionStorage.removeItem(storageKey)
        } catch { /* Session storage can be disabled independently. */ }
        restored = true
        flushAll()
      }
      const snapshot = new Map(records)
      const found: Saved[] = []
      let cursor: string | null = null
      let version: number | undefined
      do {
        const page: { rows: Saved[], next: string | null, version: number } = await client.api.invoke('list', { cursor, version })
        found.push(...page.rows)
        cursor = page.next
        version = page.version
      } while (cursor)
      const foundIds = new Set(found.map((record) => record.item.id))
      for (const [id, original] of snapshot) {
        if (!foundIds.has(id) && !dirty.has(id) && records.get(id) === original) {
          records.delete(id)
        }
      }
      for (const record of found) {
        if (!dirty.has(record.item.id)) {
          records.set(record.item.id, record)
        }
      }
    } catch (e) {
      loadError.value = e instanceof Error ? e.message : '暂时无法读取笔记'
    } finally {
      loading.value = false
    }
  }
  async function keepCopy(id: string) {
    const draft = drafts.get(id)
    if (!draft || saving.has(id)) {
      return
    }
    const duplicate = copy(draft.item)
    duplicate.id = crypto.randomUUID()
    duplicate.title = (duplicate.title.slice(0, duplicate.kind === 'folder' ? 52 : 290) || '无标题') + '（副本）'
    edit(duplicate)
    await flush(duplicate.id)
    if (errors.has(duplicate.id)) {
      return
    }
    drafts.delete(id)
    dirty.delete(id)
    errors.delete(id)
    void persist(id)
    await load()
  }
  async function purge(id: string, revision: number, key: string) {
    if (loading.value || purging.value || dirty.has(id) || saving.has(id)) {
      return false
    }
    purging.value = true
    try {
      await client.api.invoke('purge', { id, revision }, { idempotencyKey: key })
      records.delete(id)
      errors.delete(id)
      return true
    } finally {
      purging.value = false
    }
  }
  function flushAll() {
    for (const id of drafts.keys()) {
      void flush(id)
    }
  }
  return { purge, purging, records, errors, dirty, saving, loading, loadError, edit, load, flush, flushAll, keepCopy }
}
