import type { AppClient } from '@t-box/app-sdk'
import type { Item, Saved } from '@t-box/notes-contracts'
import { validate } from '@t-box/notes-contracts'
import { reactive, ref } from 'vue'

interface Draft {
  item: Item
  revision: number
  attempt?: { item: Item, key: string }
}

export function notebook(client: AppClient, subject: string) {
  const records = reactive(new Map<string, Saved>())
  const errors = reactive(new Map<string, string>())
  const drafts = new Map<string, Draft>()
  const saving = reactive(new Set<string>())
  const purging = ref(false)
  const loading = ref(false)
  const loadError = ref('')
  const dirty = reactive(new Set<string>())
  let restored = false
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const storageKey = 'notes.unsent.' + subject
  const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value))
  function persist() {
    try {
      if (drafts.size) {
        sessionStorage.setItem(storageKey, JSON.stringify([...drafts.values()]))
      } else {
        sessionStorage.removeItem(storageKey)
      }
    } catch { /* Memory still holds the edit while the server is reachable. */ }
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
        persist()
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
        persist()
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
    persist()
    clearTimeout(timers.get(id))
    timers.set(id, setTimeout(() => void flush(id), 450))
  }
  async function load() {
    if (loading.value || purging.value) {
      return
    }
    loading.value = true
    loadError.value = ''
    try {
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
      if (!restored) {
        restored = true
        let pending: Draft[] = []
        try {
          pending = JSON.parse(sessionStorage.getItem(storageKey) ?? '[]')
        } catch { /* No recoverable drafts. */ }
        for (const draft of pending) {
          drafts.set(draft.item.id, draft)
          records.set(draft.item.id, { item: draft.item, revision: draft.revision, updated: new Date().toISOString() })
          dirty.add(draft.item.id)
          await flush(draft.item.id)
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
    persist()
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
