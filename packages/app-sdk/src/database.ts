import type { AppTransport } from './index.js'
import { SdkErrorCode } from './error-codes.js'

export type DatabaseValue = string | number | boolean | null | DatabaseValue[] | { [key: string]: DatabaseValue }
export type DatabaseDocument = Record<string, DatabaseValue> & { id: string }
export type DatabaseMigration = { version: number, collection: string } & (
  | { action: 'rename', from: string, to: string } |
  { action: 'default', field: string, value: DatabaseValue } |
  { action: 'index' | 'dropIndex', field: string }
)
export interface DatabaseOptions { version?: number, migrations?: DatabaseMigration[] }
export interface DatabasePayload { id: string, data: string | null }
export interface DatabaseQuery { orderBy?: string, direction?: 'asc' | 'desc', equals?: string | number, limit?: number, offset?: number }
export type DatabaseWrite = { collection: string } & (
  | { action: 'insert' | 'put', document: DatabaseDocument } |
  { action: 'remove', id: string }
)
export interface DatabaseChange { name: string, version: number, revision: number, collections: string[] }
export interface SyncStatus {
  phase: 'idle' | 'offline' | 'syncing' | 'failed' | 'conflict'
  pending: number
  conflicts: { key: string, id: string, version: number }[]
}
export interface DatabaseInfo { version: number, revision: number, bytes: number, quota: number }
export interface DatabasePage { rows: DatabaseDocument[], revision: number, total: number }

export function createDatabase(call: AppTransport['call'], report: (callback: () => void) => void) {
  const listeners = new Set<(event: DatabaseChange) => void>()
  let epoch = 0
  return {
    clear() {
      epoch++
      listeners.clear()
    },
    receive(data: unknown) {
      for (const listener of listeners) {
        report(() => listener(data as DatabaseChange))
      }
    },
    async open(name: string, options: DatabaseOptions = {}) {
      const opened = epoch
      const version = options.version ?? 1
      function check() {
        if (opened !== epoch) {
          throw SdkErrorCode.SESSION_CHANGED()
        }
      }
      async function request<T>(op: string, data: object = {}) {
        check()
        const result = await call<T>('database.request', { op, name, version, ...data })
        check()
        return result
      }
      await request<DatabaseInfo>('open', { migrations: options.migrations ?? [] })
      const transaction = (writes: DatabaseWrite[], expectedRevision?: number) =>
        request<DatabaseInfo>('write', { writes, expectedRevision })
      return {
        info: () => request<DatabaseInfo>('info'),
        sync: {
          async register(rule: { collection: string, conflict?: 'manual' | 'remote' }) {
            async function sync<T>(op: string, extra: object = {}) {
              check()
              const result = await call<T>('database.sync', { name, version, collection: rule.collection, op, ...extra })
              check()
              return result
            }
            await sync('register', { policy: rule.conflict ?? 'manual' })
            return {
              status: () => sync<SyncStatus>('status'),
              retry: () => sync<void>('retry'),
              stop: () => sync<void>('stop'),
              conflict: (key: string) => sync<{ local: DatabaseDocument | null, remote: DatabaseDocument | null }>('conflict', { key }),
              resolve: (key: string, choice: 'local' | 'remote') => sync<void>('resolve', { key, choice }),
            }
          },
        },
        transaction,
        /** UTF-8 payloads share the index transaction. null removes a payload. The host never syncs their content automatically. */
        commit: (writes: DatabaseWrite[], payloads: DatabasePayload[], expectedRevision?: number) =>
          request<DatabaseInfo>('commit', { writes, payloads, expectedRevision }),
        payload: (id: string) => request<string | null>('payload', { id }),
        onChange(listener: (event: DatabaseChange) => void) {
          check()
          const receive = (event: DatabaseChange) => {
            if (event.name === name) {
              listener(event)
            }
          }
          listeners.add(receive)
          return () => {
            listeners.delete(receive)
          }
        },
        collection(collection: string) {
          const page = (query: DatabaseQuery = {}) => request<DatabasePage>('find', { collection, query })
          return {
            page,
            find: async (query?: DatabaseQuery) => (await page(query)).rows,
            async get(id: string) {
              if (typeof id !== 'string' || !id) {
                throw SdkErrorCode.INVALID_ARGUMENTS()
              }
              return (await page({ equals: id })).rows[0] ?? null
            },
            async insert(data: Record<string, DatabaseValue>) {
              const document = { ...data, id: data.id === undefined ? crypto.randomUUID() : data.id }
              if (typeof document.id !== 'string') {
                throw SdkErrorCode.INVALID_ARGUMENTS()
              }
              await transaction([{ collection, action: 'insert', document: { ...document, id: document.id } }])
              return document.id
            },
            put: (document: DatabaseDocument) => transaction([{ collection, action: 'put', document }]),
            remove: (id: string) => transaction([{ collection, action: 'remove', id }]),
          }
        },
      }
    },
  }
}
