import { SdkErrorCode } from '@t-box/app-sdk'
import { deviceApplicationScope } from './deviceStorage'

type Migrations = Readonly<Record<string, (userId: string) => string>>
const changes = new EventTarget()
const maxSize = 64000

/** The same origin hosts all clients. Only a scoped key notification crosses windows. */
export function applicationStorage(
  appId: string,
  userId: string | undefined,
  subject: string,
  migrations: Migrations | undefined,
  assertCurrent: () => void,
) {
  const prefix = `tbox.app.${appId}.${deviceApplicationScope(appId, userId, subject)}.`
  function fullKey(key: string) {
    if (typeof key !== 'string' || !/^[\w.-]{1,80}$/.test(key)) {
      throw SdkErrorCode.INVALID_STORAGE_KEY()
    }
    return prefix + key
  }
  function read(key: string) {
    assertCurrent()
    const path = fullKey(key)
    let serialized = localStorage.getItem(path)
    if (serialized === null && userId && migrations && Object.hasOwn(migrations, key)) {
      const legacy = migrations[key]!(userId)
      try {
        const previous = localStorage.getItem(legacy)
        if (previous !== null && previous.length <= maxSize) {
          JSON.parse(previous)
          localStorage.setItem(path, previous)
          serialized = previous
        }
      } catch { /* An invalid legacy preference must not prevent startup. */ }
    }
    return JSON.parse(serialized || 'null') as unknown
  }
  function change<T>(key: string, action: (path: string) => T): Promise<T> {
    const path = fullKey(key)
    function run() {
      assertCurrent()
      const result = action(path)
      changes.dispatchEvent(new CustomEvent('change', { detail: path }))
      return result
    }
    // The synchronous fallback also covers all windows within a single host.
    return typeof globalThis.navigator?.locks?.request === 'function' ? navigator.locks.request(path, run) : Promise.resolve(run())
  }
  function serialize(value: unknown) {
    const data = JSON.stringify(value)
    if (data === undefined || data.length > maxSize) {
      throw SdkErrorCode.INVALID_STORAGE_VALUE()
    }
    return data
  }
  return {
    async get(key: string) {
      return read(key)
    },
    set(key: string, value: unknown) {
      const serialized = serialize(value)
      return change(key, (path) => localStorage.setItem(path, serialized))
    },
    remove: (key: string) => change(key, (path) => localStorage.removeItem(path)),
    prepend(key: string, value: unknown, limit: number) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 256 || serialize(value).length > maxSize - 2) {
        throw SdkErrorCode.INVALID_STORAGE_VALUE()
      }
      return change(key, (path) => {
        const before = read(key)
        if (before !== null && !Array.isArray(before)) {
          throw SdkErrorCode.INVALID_STORAGE_VALUE()
        }
        const entries = [value, ...(before ?? []).slice(0, limit - 1)]
        // A large entry evicts the oldest items before hitting the per-key budget.
        let encoded = JSON.stringify(entries)
        while (encoded.length > maxSize && entries.length > 1) {
          entries.pop()
          encoded = JSON.stringify(entries)
        }
        localStorage.setItem(path, encoded)
        return entries
      })
    },
    subscribe(receive: (key: string) => void) {
      const notify = (path: string | null) => {
        if (path?.startsWith(prefix)) {
          receive(path.slice(prefix.length))
        }
      }
      const sameHost = (event: Event) => notify((event as CustomEvent<string>).detail)
      const otherHost = (event: StorageEvent) => notify(event.key)
      changes.addEventListener('change', sameHost)
      window.addEventListener('storage', otherHost)
      return () => {
        changes.removeEventListener('change', sameHost)
        window.removeEventListener('storage', otherHost)
      }
    },
  }
}
