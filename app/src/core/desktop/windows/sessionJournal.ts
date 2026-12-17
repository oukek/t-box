import { ErrorCode } from '../../../error-codes'

// LocalStorage may lag behind the renderer on a hard kill. Acknowledge
// checkpoints only when the transaction containing the entire stack commits.
interface RecordValue {
  at: number
  value: string
}

let database: Promise<IDBDatabase> | undefined
function connect() {
  return database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('tbox.host.windows', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('sessions')
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => {
        db.close()
        database = undefined
      }
      db.onclose = () => {
        database = undefined
      }
      resolve(db)
    }
    request.onerror = request.onblocked = () => reject(ErrorCode.INTERNAL_WINDOW_STORAGE_UNAVAILABLE())
  })
}

async function access(key: string, record?: RecordValue) {
  const db = await connect()
  return new Promise<RecordValue | undefined>((resolve, reject) => {
    const tx = record
      ? db.transaction('sessions', 'readwrite', { durability: 'strict' })
      : db.transaction('sessions', 'readonly')
    const store = tx.objectStore('sessions')
    const read = record ? undefined : store.get(key)
    if (record) {
      store.put(record, key)
    }
    tx.oncomplete = () => resolve(read?.result)
    tx.onabort = () => reject(tx.error)
  })
}

async function readRecord(key: string): Promise<RecordValue | undefined> {
  let record: RecordValue | undefined
  try {
    record = await access(key)
  } catch { /* Use the legacy store when IndexedDB is unavailable. */ }
  try {
    const raw = localStorage.getItem(key)
    if (raw) {
      const fallback = JSON.parse(raw)
      if (!record || fallback?.at > record.at) {
        return typeof fallback?.value === 'string' && Number.isFinite(fallback.at) ? fallback : { at: 0, value: raw }
      }
    }
  } catch { /* Invalid or disabled fallback storage. */ }
  return record
}

export async function readSession(key: string, legacyKeys: string[] = []) {
  const current = await readRecord(key)
  // An empty shared session also supersedes both old orientations. Never
  // merge stacks: an older one may still contain explicitly closed windows.
  if (current || !legacyKeys.length) {
    return current?.value ?? null
  }
  const previous = await Promise.all(legacyKeys.map(readRecord))
  let latest: RecordValue | undefined
  for (const entry of previous) {
    if (entry && (!latest || entry.at > latest.at)) {
      latest = entry
    }
  }
  return latest?.value ?? null
}

export async function writeSession(key: string, value: string) {
  const record = { at: Date.now(), value }
  try {
    await access(key, record)
  } catch {
    try {
      localStorage.setItem(key, JSON.stringify(record))
    } catch {
      return false
    }
    return true
  }
  return true
}
