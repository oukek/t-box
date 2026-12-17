import type { DataSource, EntityManager } from 'typeorm'
import { createHash, randomUUID } from 'node:crypto'
import { APPLICATION_FILE_MAX_BYTES } from '@t-box/app-contracts'
import { ResourceEntity } from '@t-box/server-foundation/persistence/resource-entity'
import { isoTime } from '@t-box/server-foundation/time'
import { IsNull } from 'typeorm'
import { ApplicationFileGrantEntity } from '../db/records/applications-entities.js'
import { UserNotificationEntity } from '../db/records/operations-entities.js'
import { ErrorCode } from '../error-codes.js'

const table = 'application_transfer_runs'
const hash = (text: string) => createHash('sha256').update(text).digest()
const renew = () => 'DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 60 SECOND)'
const now = () => 'UTC_TIMESTAMP(3)'
const expired = () => ErrorCode.APP_RUNTIME_EXPIRED('执行权已变更，请重新同步任务')
type Kind = 'upload' | 'download'
interface Run {
  id: string
  input_hash: Buffer
  owner_hash: Buffer
  epoch: number
  expired: number | string
  status: string
  progress: number
  result_id: string | null
}
interface Scope { user_id: string, app_id: string, generation: number }
interface Fence extends Scope { id: string, epoch: number, owner_hash: Buffer, input_hash: Buffer }

function fingerprint(kind: Kind, input: Record<string, unknown>) {
  const { fileId, name, size, digest } = input
  if (kind === 'download' && typeof fileId === 'string' && /^[a-f0-9-]{36}$/i.test(fileId)) {
    return hash(JSON.stringify([kind, fileId]))
  }
  if (kind === 'upload' && typeof name === 'string' && name.trim() && name.length <= 200 && !/[\\/\0]/.test(name) &&
    typeof size === 'number' && Number.isSafeInteger(size) && size > 0 && size <= APPLICATION_FILE_MAX_BYTES &&
    typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest)) {
    return hash(JSON.stringify([kind, name, size, digest]))
  }
  throw ErrorCode.INVALID_ARGUMENTS('任务文件信息无效')
}

export function transferFence(header: unknown, user: string, app: string, generation: number, kind: Kind, input: Record<string, unknown>): Fence | undefined {
  if (header === undefined) {
    return
  }
  const match = typeof header === 'string' && /^([a-f0-9-]{36}):(\d{1,10}):([a-f0-9-]{36})$/i.exec(header)
  if (!match) {
    throw expired()
  }
  return { user_id: user, app_id: app, generation, id: match[1]!, epoch: Number(match[2]), owner_hash: hash(match[3]!), input_hash: fingerprint(kind, input) }
}

export class TransferRuns {
  constructor(private source: DataSource) {}

  private async lock(db: EntityManager, where: Scope & { id?: string, operation_hash?: Buffer }) {
    return db.createQueryBuilder().select('r.id', 'id').addSelect('r.epoch', 'epoch').addSelect('r.owner_hash', 'owner_hash').addSelect('r.input_hash', 'input_hash').addSelect('r.status', 'status').addSelect('r.progress', 'progress').addSelect('r.result_id', 'result_id').addSelect('r.expires_at <= UTC_TIMESTAMP(3)', 'expired').from(table, 'r').where(where).setLock('pessimistic_write').getRawOne<Run>()
  }

  async join(user: string, app: string, generation: number, operation: Buffer, token: Buffer, kind: Kind, input: unknown) {
    const data = (input ?? {}) as Record<string, unknown>
    const inputHash = fingerprint(kind, data)
    const where = { user_id: user, app_id: app, generation, operation_hash: operation }
    const { action, epoch } = data
    return this.source.transaction(async (db) => {
      // Reserve the old protocol's key too. Never convert an existing, possibly
      // already executed, single-device claim to a transferable operation.
      if (!action) {
        const marker = hash(randomUUID())
        await db.createQueryBuilder().insert().into('application_task_claims').values({ ...where, owner_hash: marker }).orIgnore().execute()
        const fresh = await db.createQueryBuilder().select('c.owner_hash', 'owner').from('application_task_claims', 'c').where({ ...where, owner_hash: marker }).getRawOne()
        if (fresh) {
          await db.createQueryBuilder().insert().into(table).values({ ...where, id: randomUUID(), kind, owner_hash: token, input_hash: inputHash, expires_at: renew }).execute()
        }
      }
      const run = await this.lock(db, where)
      if (!run) {
        return { acquired: false, status: 'legacy' }
      }
      if (!inputHash.equals(run.input_hash)) {
        throw ErrorCode.INVALID_ARGUMENTS('同一任务不能更换文件')
      }
      const current = token.equals(run.owner_hash)
      if (run.status === 'completed' && run.result_id) {
        const granted = await db.getRepository(ApplicationFileGrantEntity).existsBy({ user_id: user, app_id: app, generation, resource_id: run.result_id })
        const row = granted && await db.getRepository(ResourceEntity).findOneBy({ id: run.result_id, user_id: user, deleted_at: IsNull() })
        if (!row) {
          throw ErrorCode.FILE_NOT_FOUND()
        }
        const file = { id: row.id, name: row.name, size: row.size, mimeType: row.mime_type, source: row.source, createdAt: isoTime(row.created_at) }
        return { acquired: false, id: run.id, status: run.status, resultId: row.id, file, progress: 100 }
      }
      if (run.status !== 'running') {
        return { acquired: false, id: run.id, status: run.status, resultId: run.result_id, progress: run.progress }
      }
      if (action) {
        if (!current || epoch !== run.epoch || Number(run.expired)) {
          throw expired()
        }
        const fence = { ...where, id: run.id, epoch: run.epoch, owner_hash: token, input_hash: inputHash }
        if (action === 'complete' && kind === 'download' && run.progress === 99) {
          await this.finish(db, fence, String(data.fileId), kind)
        } else if (action === 'cancel') {
          await db.createQueryBuilder().update(table).set({ status: 'cancelled', updated_at: now }).where({ id: run.id }).execute()
        } else if (action !== 'heartbeat') {
          throw ErrorCode.INVALID_ARGUMENTS()
        }
        if (action !== 'heartbeat') {
          return { acquired: false, status: action === 'complete' ? 'completed' : 'cancelled' }
        }
      }
      const acquired = current || Number(run.expired) === 1
      if (acquired) {
        if (Number(run.expired)) {
          run.epoch++
          if (!current && kind === 'download') {
            run.progress = 0
          }
        }
        await db.createQueryBuilder().update(table).set({ owner_hash: token, epoch: run.epoch, expires_at: renew, updated_at: now, progress: run.progress }).where({ id: run.id }).execute()
      }
      return { acquired, id: run.id, epoch: run.epoch, status: 'running', progress: run.progress }
    })
  }

  async check(fence: Fence, progress?: number) {
    return this.source.transaction(async (db) => {
      const run = await this.lock(db, fence)
      if (!run || Number(run.expired) || run.status !== 'running') {
        throw expired()
      }
      await db.createQueryBuilder().update(table).set({ progress: progress ?? run.progress, expires_at: renew, updated_at: now }).where({ id: run.id }).execute()
    })
  }

  async finish(db: EntityManager, fence: Fence, resultId: string, kind: Kind) {
    // Commit the grant, terminal state and unique inbox entry together.
    const result = await db.createQueryBuilder().update(table).set({ progress: 100, status: 'completed', result_id: resultId, updated_at: now }).where({ ...fence, status: 'running' }).andWhere('expires_at > UTC_TIMESTAMP(3)').execute()
    if (!result.affected) {
      throw expired()
    }
    await db.getRepository(UserNotificationEntity).insert({
      id: randomUUID(),
      user_id: fence.user_id,
      source_app_id: fence.app_id,
      source_key: 'transfer:' + fence.id,
      kind: 'message',
      content: { style: 'success', title: kind === 'upload' ? '文件上传完成' : '文件下载完成', actions: [] },
    })
  }

  async list(user: string) {
    return this.source.createQueryBuilder().select('r.id', 'id').addSelect('r.app_id', 'appId').addSelect('r.kind', 'kind').addSelect('r.progress', 'progress').addSelect('IF(r.status=\'running\' AND r.expires_at<=UTC_TIMESTAMP(3),\'waiting\',r.status)', 'status').from(table, 'r').innerJoin('application_installations', 'i', 'i.user_id=r.user_id AND i.app_id=r.app_id AND i.generation=r.generation').where('r.user_id=:user AND i.status=\'active\' AND JSON_CONTAINS(i.grants, JSON_QUOTE(\'files\'))', { user }).andWhere('r.updated_at > DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 DAY)').orderBy('r.updated_at', 'DESC').limit(30).getRawMany()
  }
}
