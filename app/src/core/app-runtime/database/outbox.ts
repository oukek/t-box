import type { DatabaseDocument, DatabaseWrite } from '@t-box/app-sdk'
import type { Snapshot } from './engine'
import { SdkErrorCode } from '@t-box/app-sdk'
import { createRequestId } from '../../identifiers'

export interface RemoteRow { id: string, version: number, document: DatabaseDocument | null }
interface Pending {
  id: string
  key: string
  document: DatabaseDocument | null
  conflict?: RemoteRow
}
export interface Outbox {
  generation: number
  policy: 'manual' | 'remote'
  cursor: number
  versions: Map<string, number>
  pending: Pending[]
}
export type Receipt = { applied: true, version: number } | { applied: false, conflict: RemoteRow }
export interface Page { changes: RemoteRow[], more: boolean }

function add(queue: Outbox, id: string, document: DatabaseDocument | null) {
  // Invalidate an open review if another window edits the same row.
  const conflict = queue.pending.find((job) => job.id === id && job.conflict)
  if (conflict) {
    conflict.key = createRequestId()
  }
  queue.pending.push({ id, key: createRequestId(), document: structuredClone(document) })
}
export function register(db: Snapshot, collection: string, generation: number, policy: unknown) {
  if (policy !== 'manual' && policy !== 'remote') {
    throw SdkErrorCode.INVALID_ARGUMENTS()
  }
  const rules = db.sync ??= new Map<string, Outbox>()
  const existing = rules.get(collection)
  if (existing?.generation === generation) {
    if (existing.policy !== policy) {
      throw SdkErrorCode.DATABASE_CONFLICT('该集合已注册其他同步规则')
    }
    return existing
  }
  if (!existing && rules.size >= 64) {
    throw SdkErrorCode.DATABASE_QUOTA()
  }
  // A new installation may explicitly bind retained documents. Never replay
  // operations, tombstones or receipts issued by a previous installation.
  const queue: Outbox = { generation, policy, cursor: 0, versions: new Map(), pending: [] }
  for (const row of db.tables.get(collection)?.rows.values() ?? []) {
    add(queue, row.id, row)
  }
  rules.set(collection, queue)
  return queue
}
export function enqueue(db: Snapshot, write: DatabaseWrite, generation: number | undefined) {
  const queue = db.sync?.get(write.collection)
  if (!queue || queue.generation !== generation) {
    return
  }
  if (write.action === 'remove') {
    add(queue, write.id, null)
  } else {
    add(queue, write.document.id, write.document)
  }
}
export function nextMutation(queue: Outbox) {
  const blocked = new Set(queue.pending.filter((item) => item.conflict).map((item) => item.id))
  const item = queue.pending.find((item) => !blocked.has(item.id))
  if (item) {
    return { key: item.key, mutation: { id: item.id, base: queue.versions.get(item.id) ?? 0, document: item.document } }
  }
}
export function resolveConflict(queue: Outbox, key: string, choice: unknown): RemoteRow | undefined {
  const item = queue.pending.find((job) => job.key === key)
  if (!item?.conflict || (choice !== 'local' && choice !== 'remote')) {
    throw SdkErrorCode.DATABASE_CONFLICT()
  }
  const remote = item.conflict
  queue.versions.set(item.id, remote.version)
  const latest = queue.pending.filter((job) => job.id === item.id).at(-1)!
  queue.pending = queue.pending.filter((job) => job.id !== item.id)
  if (choice === 'remote') {
    return remote
  }
  add(queue, item.id, latest.document)
}
export function acknowledge(queue: Outbox, key: string, result: Receipt) {
  const item = queue.pending.find((job) => job.key === key)
  if (!item || item.conflict) {
    return
  }
  if (result.applied === true && Number.isSafeInteger(result.version) && result.version > (queue.versions.get(item.id) ?? 0)) {
    queue.versions.set(item.id, result.version)
    queue.pending = queue.pending.filter((job) => job !== item)
  } else if (result.applied === false && result.conflict?.id === item.id && Number.isSafeInteger(result.conflict.version)) {
    item.conflict = result.conflict
    if (queue.policy === 'remote') {
      return resolveConflict(queue, key, 'remote')
    }
  } else {
    throw SdkErrorCode.INVALID_ARGUMENTS('同步回执无效')
  }
}
export function merge(queue: Outbox, page: Page) {
  const writes: RemoteRow[] = []
  for (const row of page.changes) {
    if (!Number.isSafeInteger(row.version) || row.version <= queue.cursor) {
      throw SdkErrorCode.INVALID_ARGUMENTS()
    }
    queue.cursor = row.version
    // Concurrent edits keep their original base. The next push will either
    // acknowledge an earlier retry or surface a conflict, never overwrite them.
    if (queue.pending.some((item) => item.id === row.id) || (queue.versions.get(row.id) ?? 0) >= row.version) {
      continue
    }
    queue.versions.set(row.id, row.version)
    writes.push(row)
  }
  return writes
}
