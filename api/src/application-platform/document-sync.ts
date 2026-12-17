import type { DataSource } from 'typeorm'
import { createHash } from 'node:crypto'
import { validId } from '@t-box/app-contracts'
import { ApplicationInstallationEntity } from '../db/records/applications-entities.js'
import { ErrorCode } from '../error-codes.js'

interface Row {
  record_id: Buffer
  revision: string
  document: string | null
  operation_id: string
  fingerprint: string
}

function check(condition: unknown): asserts condition {
  if (!condition) {
    throw ErrorCode.INVALID_APP_INVOCATION('同步请求无效')
  }
}
function integer(value: unknown): asserts value is number {
  check(Number.isSafeInteger(value) && Number(value) >= 0)
}
function remote(row: Row) {
  return { id: String(row.record_id), version: Number(row.revision), document: row.document === null ? null : JSON.parse(row.document) }
}

const documentsTable = 'application_sync_documents'
const usageTable = 'application_sync_usage'
const columns = ['record_id', 'revision', 'document', 'operation_id', 'fingerprint']

// Only private SDK documents. No business routes, credentials or executable
// callbacks are accepted from the local queue.
export async function syncDocuments(source: DataSource, user: string, appId: string, input: unknown, key: unknown) {
  check(validId(appId) && input && typeof input === 'object')
  const { releaseId, generation, database, collection, after, mutation } = input as Record<string, unknown>
  check(typeof releaseId === 'string' && Number.isSafeInteger(generation))
  for (const name of [database, collection]) {
    check(typeof name === 'string' && /^[a-z][\w.-]{0,63}$/i.test(name))
  }
  const owner = { user_id: user, app_id: appId }
  const scope = { ...owner, db_name: database, collection_name: collection }
  return source.transaction(async (manager) => {
    // Serialize version allocation, the write and grant checks with uninstall.
    const installed = await manager.getRepository(ApplicationInstallationEntity).findOne({
      where: owner,
      select: { release_id: true, generation: true, status: true, grants: true },
      lock: { mode: 'pessimistic_write' },
    })
    if (!installed || installed.status !== 'active' || installed.release_id !== releaseId || Number(installed.generation) !== generation) {
      throw ErrorCode.APP_RUNTIME_EXPIRED()
    }
    const grants = typeof installed.grants === 'string' ? JSON.parse(installed.grants) : installed.grants
    if (!Array.isArray(grants) || !grants.includes('storage') || !grants.includes('storage.sync')) {
      throw ErrorCode.APP_PERMISSION_REVOKED()
    }
    const documents = () => manager.createQueryBuilder().from(documentsTable, 'd').where(scope)
    if (mutation === undefined) {
      integer(after)
      const rows = await documents().select(columns).andWhere('d.revision > :after', { after }).orderBy('d.revision', 'ASC').limit(11).getRawMany<Row>()
      return { changes: rows.slice(0, 10).map(remote), more: rows.length > 10 }
    }
    check(typeof key === 'string' && /^[\w-]{16,80}$/.test(key) && mutation && typeof mutation === 'object')
    const { id, base, document } = mutation as Record<string, unknown>
    integer(base)
    check(typeof id === 'string' && /^[\w.-]{1,128}$/.test(id))
    check(document === null || (document && typeof document === 'object' && !Array.isArray(document) && (document as { id: unknown }).id === id))
    const serialized = document === null ? null : JSON.stringify(document)
    check(!serialized || serialized.length <= 64000)
    const fingerprint = createHash('sha256').update(JSON.stringify([id, base, document])).digest('hex')
    const previous = await documents().select(columns).andWhere({ record_id: id }).getRawOne<Row>()
    if (previous?.operation_id === key) {
      check(previous.fingerprint === fingerprint)
      return { applied: true, version: Number(previous.revision) }
    }
    // A replay after another writer has committed cannot pass the old base.
    if (Number(previous?.revision ?? 0) !== base) {
      return { applied: false, conflict: previous ? remote(previous) : { id, version: 0, document: null } }
    }
    const stats = await manager.createQueryBuilder().select(['records', 'payload_bytes']).from(usageTable, 'usage').where(owner).getRawOne<{ records: number, payload_bytes: string }>()
    const records = Number(stats?.records ?? 0) + (previous ? 0 : 1)
    const bytes = Number(stats?.payload_bytes ?? 0) + Buffer.byteLength(serialized ?? '') - Buffer.byteLength(previous?.document ?? '')
    if (records > 50000 || bytes > 8 * 1024 * 1024) {
      throw ErrorCode.INVALID_APP_INVOCATION('云端应用数据已达上限')
    }
    await manager.createQueryBuilder().insert().into(usageTable).values({ ...owner, records, payload_bytes: bytes }).orUpdate(['records', 'payload_bytes'], ['user_id', 'app_id']).execute()
    const last = await documents().select('MAX(d.revision)', 'latest').getRawOne<{ latest: string | null }>()
    const version = Number(last?.latest ?? 0) + 1
    await manager.createQueryBuilder().insert().into(documentsTable).values({ ...scope, record_id: id, revision: version, document: serialized, operation_id: key, fingerprint }).orUpdate(['revision', 'document', 'operation_id', 'fingerprint'], [...Object.keys(scope), 'record_id']).execute()
    return { applied: true, version }
  })
}
