import type { DatabaseChange } from '@t-box/app-sdk'
import type { Snapshot } from './engine'
import { SdkErrorCode } from '@t-box/app-sdk'
import { execute, parseDatabaseRequest, quota } from './engine'
import { applyPayloads, parsePayloads, payloadId } from './payloads'

const store = 'collections'
const observers = new Set<(scope: string, event: DatabaseChange) => void>()

function owner(appId: string, userId?: string) {
  return JSON.stringify([appId, userId ?? null])
}

export async function databaseUsage(appId: string, userId?: string) {
  const connection = await connect()
  try {
    return await new Promise<{ bytes: number, count: number }>((resolve, reject) => {
      const request = connection.transaction(store).objectStore(store).get([owner(appId, userId)])
      request.onsuccess = () => resolve({ bytes: (request.result?.bytes ?? 0) + (request.result?.payloadBytes ?? 0), count: request.result?.count ?? 0 })
      request.onerror = () => reject(SdkErrorCode.DATABASE_UNAVAILABLE())
    })
  } finally {
    connection.close()
  }
}

function connect() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(SdkErrorCode.DATABASE_UNAVAILABLE())
      return
    }
    const request = indexedDB.open('tbox.application-databases.v1', 1)
    request.onupgradeneeded = () => request.result.createObjectStore(store)
    request.onerror = () => reject(SdkErrorCode.DATABASE_UNAVAILABLE())
    request.onsuccess = () => resolve(request.result)
  })
}

// A single read/write transaction serializes competing windows, including the
// app-wide quota counter. Never await arbitrary work inside an IDB callback.
interface Outcome<T> { result: T, change?: DatabaseChange, dirty?: boolean }
function operation<T>(connection: IDBDatabase, scope: string, name: string, writable: boolean, signal: AbortSignal, authorize: () => void, run: (db: Snapshot) => Outcome<T>, payloads?: ReturnType<typeof parsePayloads>, readId?: string) {
  return new Promise<Outcome<T>>((resolve, reject) => {
    authorize()
    signal.throwIfAborted()
    const tx = connection.transaction(store, writable ? 'readwrite' : 'readonly')
    const records = tx.objectStore(store)
    const key = [scope, name]
    const totals = writable ? records.get([scope]) : undefined
    const current = records.get(key)
    const content = readId ? records.get([...key, readId]) : undefined
    let output: Outcome<T>
    let failure: unknown
    const cancel = () => {
      try {
        tx.abort()
      } catch { /* The commit has already finished. */ }
    }
    signal.addEventListener('abort', cancel, { once: true })
    current.onsuccess = () => {
      try {
        authorize()
        const db: Snapshot = current.result ?? { version: 0, bytes: 0, revision: 0, tables: new Map() }
        const previous = db.bytes
        output = run(db)
        if ((output.change || output.dirty) && totals) {
          const usage = totals.result ?? { bytes: 0, count: 0 }
          usage.bytes += db.bytes - previous
          usage.count += current.result ? 0 : 1
          if (usage.bytes > quota || usage.count > 32) {
            throw SdkErrorCode.DATABASE_QUOTA()
          }
          if (payloads) {
            applyPayloads(db, usage, payloads, (id, data) => {
              if (data === null) {
                records.delete([...key, id])
              } else {
                records.put(data, [...key, id])
              }
            })
          }
          records.put(db, key)
          records.put(usage, [scope])
        }
      } catch (error) {
        failure = error
        cancel()
      }
    }
    tx.onabort = () => {
      signal.removeEventListener('abort', cancel)
      reject(failure ?? signal.reason ?? (tx.error?.name === 'QuotaExceededError' ? SdkErrorCode.DATABASE_QUOTA() : SdkErrorCode.DATABASE_UNAVAILABLE()))
    }
    tx.oncomplete = () => {
      signal.removeEventListener('abort', cancel)
      resolve(content ? { result: (content.result ?? null) as T } : output)
    }
  })
}

export async function accessDatabase<T>(appId: string, userId: string | undefined, name: string, writable: boolean, signal: AbortSignal, authorize: () => void, run: (db: Snapshot) => Outcome<T>, payloads?: ReturnType<typeof parsePayloads>, readId?: string) {
  const scope = owner(appId, userId)
  const connection = await connect()
  try {
    const { result, change } = await operation(connection, scope, name, writable, signal, authorize, run, payloads, readId)
    signal.throwIfAborted()
    authorize()
    if (change) {
      for (const listener of observers) {
        listener(scope, change)
      }
    }
    return result
  } finally {
    connection.close()
  }
}

export function createDatabaseScope(appId: string, notify: (change: DatabaseChange) => void) {
  const opened = new Set<string>()
  let active: string | undefined
  let permitted: (() => boolean) | undefined
  const observer = (scope: string, change: DatabaseChange) => {
    if (active === scope && opened.has(change.name) && permitted?.()) {
      notify(change)
    }
  }
  return {
    clear() {
      observers.delete(observer)
      opened.clear()
      active = undefined
      permitted = undefined
    },
    async request(userId: string | undefined, input: Record<string, unknown>, signal: AbortSignal, allowed: () => boolean, syncGeneration?: number) {
      // Installation generation authorizes access, but is deliberately not part
      // of the durable key: reinstall preserves data and requires a fresh grant.
      const scope = owner(appId, userId)
      const authorize = () => {
        if (!allowed()) {
          throw SdkErrorCode.CAPABILITY_UNAVAILABLE(undefined, 403)
        }
      }
      authorize()
      const payloads = input.op === 'commit' ? parsePayloads(input.payloads) : undefined
      const readId = input.op === 'payload' ? payloadId(input.id) : undefined
      // Use distinct operations so an older host rejects a commit instead of
      // accepting its metadata while silently dropping its content.
      const request = parseDatabaseRequest(payloads
        ? { ...input, op: 'write', payloads: undefined }
        : readId ? { ...input, op: 'info' } : input)
      const writable = request.op === 'write' || request.op === 'open'
      const result = await accessDatabase<unknown>(appId, userId, request.name, writable, signal, authorize, (db) => execute(db, request, syncGeneration), payloads, readId)
      if (request.op === 'open') {
        active = scope
        permitted = allowed
        opened.add(request.name)
        observers.add(observer)
      }
      return result
    },
  }
}
