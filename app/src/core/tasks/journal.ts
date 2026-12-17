import type { ApplicationTask } from '@t-box/app-contracts'
import type { Owner, TaskRow, TaskRunner } from './queue'

import type { TransferState } from './transfers'
import { ErrorCode } from './error-codes'

export type Recipe = { claim?: { operationId: string, owner: string, name?: string, lease?: TransferState } } & (
  { kind: 'upload', key: string, size: number, digest?: string, mode?: 'parts' | 'legacy', bytes?: ArrayBuffer, mime?: string } |
  { kind: 'download', fileId: string, prefix?: string, size?: number } |
  { kind: 'processing', key: string, name: string, input?: unknown, persistent: boolean }
)

export interface SavedTask extends ApplicationTask {
  account: string
  owner: Owner
  recipe: Recipe
  created: number
}

export function recordTask(account: string, row: TaskRow): SavedTask | undefined {
  const { id, title, owner, kind, status, created, recipe } = row
  if (!recipe || (recipe.kind === 'processing' && !recipe.persistent)) {
    return
  }
  const completed = status === 'completed'
  const saved = { ...recipe }
  if (completed || status === 'cancelled') {
    if (saved.kind === 'upload') {
      delete saved.bytes
    } else if (saved.kind === 'processing') {
      delete saved.input
    } else if (saved.kind === 'download') {
      delete saved.prefix
    }
  }
  return { account, id, title, owner, kind, status, created, recipe: saved, stage: row.stage, result: completed ? row.result : undefined }
}

let database: Promise<IDBDatabase> | undefined
function connect() {
  return database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('tbox.host.tasks', 1)
    open.onupgradeneeded = () => {
      open.result.createObjectStore('tasks', { keyPath: 'id' }).createIndex('account', 'account')
    }
    open.onsuccess = () => resolve(open.result)
    open.onerror = () => reject(open.error)
  })
}

// Transactions are created in submission order, including cancellation and account cleanup.
async function transaction<T>(action: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await connect()
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction('tasks', 'readwrite', { durability: 'strict' })
    const request = action(tx.objectStore('tasks'))
    tx.oncomplete = () => resolve(request.result)
    tx.onabort = () => reject(tx.error)
  })
}
export const journal = {
  get: (id: string): Promise<SavedTask | undefined> => transaction((store) => store.get(id)),
  save: (record: SavedTask) => transaction((store) => store.put(record)),
  remove: (id: string) => transaction((store) => store.delete(id)),
  // Account changes in another tab reload the host without running logout hooks.
  // Drop other accounts in the same transaction, without reading their payloads.
  resume: (account: string): Promise<SavedTask[]> => transaction((store) => {
    const index = store.index('account')
    const request = index.openKeyCursor()
    request.onsuccess = () => {
      const cursor = request.result
      if (cursor) {
        if (cursor.key !== account) {
          store.delete(cursor.primaryKey)
        }
        cursor.continue()
      }
    }
    return index.getAll(account)
  }),
  clear: (account: string) => transaction((store) => {
    const request = store.index('account').openKeyCursor(account)
    request.onsuccess = () => {
      const cursor = request.result
      if (cursor) {
        store.delete(cursor.primaryKey)
        cursor.continue()
      }
    }
    return request
  }),
}

export function recoverRow(record: SavedTask, runner?: TaskRunner): TaskRow {
  const { id, owner, created, recipe, title, kind, status, result } = record
  const row: TaskRow = { id, owner, created, recipe, title, kind, status, stage: record.stage, controller: new AbortController(), resultParams: runner?.resultParams }
  if (status === 'completed') {
    return { ...row, result, progress: 100, stage: '已完成' }
  }
  if (status === 'cancelled') {
    return { ...row, stage: record.stage || '已取消' }
  }
  if (recipe.kind === 'upload' && runner && recipe.mode !== 'legacy' && recipe.digest && recipe.bytes) {
    const pending = status === 'queued' || status === 'running'
    return { ...row, run: runner.run, status: pending ? 'queued' : 'failed', stage: pending ? '等待恢复上传' : '上传失败，请重试' }
  }
  if (kind === 'download' && (status === 'queued' || status === 'running')) {
    if (!runner) {
      throw ErrorCode.DOWNLOAD_RUNNER_MISSING()
    }
    return { ...row, run: runner.run, status: 'queued', stage: '等待恢复下载' }
  }
  const stage = kind === 'upload' ? '请重新选择原文件，上传前请检查是否已成功' : kind === 'processing' ? '请确认处理结果后再重试，可能产生用量' : '下载失败，请重试'
  return { ...row, status: 'failed', stage, run: runner?.run }
}
