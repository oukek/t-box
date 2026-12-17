import type { ApplicationBackend } from '@t-box/app-server-sdk'
import type { DataSource, EntityManager } from 'typeorm'
import type { ApplicationPlatform } from './service.js'
import { createHash, randomUUID } from 'node:crypto'
import { validId } from '@t-box/app-contracts'
import { ErrorCode } from '../error-codes.js'

const table = 'application_processing'
const leases = 'application_processing_leases'
const leaseUntil = () => 'DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 60 SECOND)'
const live = 'lease_until > UTC_TIMESTAMP(3)'
const hash = (value: string) => createHash('sha256').update(value).digest()
const recent = 'created_at > DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 30 MINUTE)'
interface Row {
  id: string
  name: string
  status: string
  progress: number
  output?: unknown
  digest: Buffer
}
function rows(db: EntityManager, output = false) {
  const query = db.createQueryBuilder().select('p.id', 'id').addSelect('p.name', 'name').addSelect('p.input_hash', 'digest').addSelect('p.progress', 'progress').addSelect('p.status', 'status').from(table, 'p')
  return output ? query.addSelect('p.output', 'output') : query
}

function view(row: Row) {
  const { id, name, status, progress } = row
  return { id, name, status, progress, ...(status === 'completed' && row.output != null ? { result: typeof row.output === 'string' ? JSON.parse(row.output) : row.output } : {}) }
}

/** A durable receipt precedes any metered call. A lost worker is never replayed. */
export class ApplicationProcessing {
  private running = new Map<string, AbortController>()
  constructor(private source: DataSource, private platform: ApplicationPlatform, private backends: ReadonlyMap<string, ApplicationBackend>) {}

  async sweep() {
    // Older workers have no lease. Keep their original deadline during rolling upgrades.
    await this.source.createQueryBuilder().update(table).set({ status: 'interrupted' }).where({ status: 'running' }).andWhere(`(created_at < DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 11 MINUTE)
        OR EXISTS (SELECT 1 FROM ${leases} WHERE task_id = ${table}.id AND lease_until <= UTC_TIMESTAMP(3)))`).execute()
    await this.source.createQueryBuilder().delete().from(leases).where('lease_until <= UTC_TIMESTAMP(3)').andWhere(`NOT EXISTS (SELECT 1 FROM ${table} WHERE id = ${leases}.task_id AND status = 'running')`).execute()
    await this.source.createQueryBuilder().update(table).set({ status: 'expired', output: null }).where('status <> \'expired\'').andWhere('NOT (' + recent + ')').execute()
  }

  async request(user: string, app: string, body: unknown): Promise<ReturnType<typeof view> | ReturnType<typeof view>[]> {
    const { releaseId, generation, platform, action, id, name, input, operationId } = (body ?? {}) as Record<string, unknown>
    if (!validId(app) || typeof releaseId !== 'string' || typeof generation !== 'number' || !Number.isSafeInteger(generation) ||
      (platform !== 'web' && platform !== 'android')) {
      throw ErrorCode.INVALID_APP_INVOCATION()
    }
    const { installation, release } = await this.platform.assertActive(user, app, { releaseId, generation })
    const handlers = this.backends.get(release.backend.binding)?.processing
    if (!handlers || !release.platforms.includes(platform)) {
      throw ErrorCode.APP_PERMISSION_DENIED()
    }
    const handler = (key: string) => {
      const h = Object.hasOwn(handlers, key) && handlers[key]
      return h && installation.grants.includes(app + '.' + h.method) ? h : undefined
    }
    const scope = { user_id: user, app_id: app, generation, release_id: releaseId }
    if (action === 'list') {
      const items = await rows(this.source.manager).where(scope).andWhere(recent).orderBy('p.status=\'running\'', 'DESC').addOrderBy('p.created_at', 'DESC').limit(10).getRawMany<Row>()
      return items.filter((row) => handler(row.name)).map(view)
    }
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id)) {
      throw ErrorCode.INVALID_ARGUMENTS()
    }
    if (action === 'get' || action === 'cancel') {
      const row = await rows(this.source.manager, true).where({ ...scope, id }).andWhere(recent).getRawOne<Row>()
      if (!row || !handler(row.name)) {
        throw ErrorCode.APP_OPERATION_NOT_FOUND()
      }
      if (action === 'cancel' && row.status === 'running') {
        const updated = await this.source.createQueryBuilder().update(table).set({ status: 'cancelled' }).where({ ...scope, id, status: 'running' }).execute()
        if (updated.affected) {
          this.running.get(id)?.abort()
          row.status = 'cancelled'
        } else {
          return this.request(user, app, { ...scope, platform, releaseId, action: 'get', id }) as Promise<ReturnType<typeof view>>
        }
      }
      return view(row)
    }
    if (action !== 'submit' || typeof name !== 'string' || !handler(name) || (operationId !== undefined &&
      (typeof operationId !== 'string' || !/^[a-z0-9][\w.:-]{0,159}$/i.test(operationId)))) {
      throw ErrorCode.INVALID_APP_INVOCATION()
    }
    if (!/^[a-z][\w-]{0,63}$/i.test(name)) {
      throw ErrorCode.INVALID_ARGUMENTS()
    }
    const operation = hash(operationId ?? '/' + id)
    const digest = hash(JSON.stringify([name, input]))
    const key = { user_id: user, app_id: app, generation, operation_hash: operation }
    const existing = await this.source.transaction(async (db) => {
      const marker = hash(randomUUID())
      await db.createQueryBuilder().insert().into('application_task_claims').values({ ...key, owner_hash: marker }).orIgnore().execute()
      const fresh = await db.createQueryBuilder().select('t.owner_hash', 'owner').from('application_task_claims', 't').where({ ...key, owner_hash: marker }).getRawOne()
      if (!fresh) {
        const prior = await rows(db).where({ ...key, release_id: releaseId }).andWhere(recent).getRawOne<Row>()
        if (!prior || !prior.digest.equals(digest)) {
          throw ErrorCode.APP_REQUEST_CONFLICT()
        }
        return prior
      }
      const active = await db.createQueryBuilder().select('p.id', 'id').from(table, 'p').where({ ...scope, status: 'running' }).setLock('pessimistic_write').getRawMany()
      if (active.length >= 3) {
        throw ErrorCode.INVALID_ARGUMENTS('已有三个任务处理中，请稍后再试')
      }
      await db.createQueryBuilder().insert().into(table).values({ ...scope, id, operation_hash: operation, input_hash: digest, name }).execute()
      await db.createQueryBuilder().insert().into(leases).values({ task_id: id, lease_until: leaseUntil }).execute()
    })
    if (existing) {
      return view(existing)
    }
    const controller = new AbortController()
    this.running.set(id, controller)
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(600000)])
    const update = async (values: Record<string, unknown>) => {
      const result = await this.source.createQueryBuilder().update(table).set(values).where({ ...scope, id, status: 'running' }).andWhere(`EXISTS (SELECT 1 FROM ${leases} WHERE task_id = :id AND ${live})`, { id }).execute()
      if (!result.affected) {
        controller.abort()
      }
    }
    const task = handler(name)!
    const report = async (progress: number) => {
      signal.throwIfAborted()
      const current = await this.platform.assertActive(user, app, { releaseId, generation })
      if (!current.installation.grants.includes(app + '.' + task.method)) {
        throw ErrorCode.APP_PERMISSION_DENIED()
      }
      await update({ progress: Math.min(99, Math.max(0, Math.floor(progress))) })
      signal.throwIfAborted()
    }
    const execute = async () => {
      await report(1)
      const result = await task.execute({ invocationId: id, subject: this.platform.subject(user, app), appId: app, generation, releaseId, method: task.method, arguments: input }, signal, report)
      await report(99)
      await update({ progress: 100, status: 'completed', output: JSON.stringify(result) })
    }
    // Only this invocation may renew its own lease. Never revive an expired worker.
    const renew = async () => {
      const result = await this.source.createQueryBuilder().update(leases).set({ lease_until: leaseUntil }).where({ task_id: id }).andWhere(live).andWhere(`EXISTS (SELECT 1 FROM ${table} WHERE id = :id AND status = 'running')`, { id }).execute()
      if (!result.affected) {
        controller.abort()
      }
    }
    const heartbeat = setInterval(() => {
      if (!signal.aborted) {
        void renew().catch(() => console.warn('APPLICATION_PROCESSING_HEARTBEAT_FAILED', id))
      }
    }, 15000)
    heartbeat.unref()
    void execute().catch(() => update({ status: 'failed' })).catch(() => console.error('APPLICATION_PROCESSING_SAVE_FAILED', id)).finally(() => {
      clearInterval(heartbeat)
      this.running.delete(id)
    })
    return { id, name, status: 'running', progress: 0 }
  }
}
