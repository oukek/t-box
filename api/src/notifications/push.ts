import type { Actor } from '@t-box/app-server-sdk'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { DataSource } from 'typeorm'
import type { NotificationService } from './service.js'
import type { Channel, Subscription, Transport } from './transport.js'
import { createHash, randomUUID } from 'node:crypto'
import { UserSessionEntity } from '@t-box/server-foundation/persistence/identity-entities'
import { parseId } from '@t-box/server-foundation/validation'
import { Raw } from 'typeorm'
import { ErrorCode } from '../error-codes.js'
import { iosVisible } from './ios-policy.js'
import { pushTransport, subscription } from './transport.js'

const devices = 'notification_devices'
const deliveries = 'notification_deliveries'
const deliveryKey = 'q.binding_id=d.binding_id AND q.notification_id=n.id'
const recent = 'n.created_at>d.started_at AND n.created_at>UTC_TIMESTAMP(3)-INTERVAL 1 HOUR'
// Read state belongs to the inbox. Delivery is acknowledged per device, never by another reader.
const eligible = `a.user_id IS NULL AND ${recent}
 AND (d.channel<>'ios' OR ${iosVisible}) AND (d.channel='web' OR n.kind<>'reminder') AND NOT JSON_CONTAINS(d.muted,JSON_QUOTE(n.source_app_id))`
interface Job { binding_id: string, notification_id: string, attempts: number }
interface Target { channel: Channel, subscription: Subscription | string }

function activeNotifications(db: DataSource) {
  return db.createQueryBuilder()
    .from(devices, 'd')
    .innerJoin('user_sessions', 's', 's.token_hash=d.session_hash AND s.user_id=d.user_id AND s.expires_at>UTC_TIMESTAMP(3)')
    .innerJoin('app_users', 'u', 'u.id=d.user_id AND u.enabled=1')
    .leftJoin('account_deactivations', 'a', 'a.user_id=d.user_id')
    .innerJoin('system_notifications', 'n', 'n.user_id=d.user_id')
}

export class PushDispatcher {
  constructor(private inbox: NotificationService, readonly transport: Transport) {}
  async bind(actor: Actor, input: unknown) {
    const { channel, address, muted, previousBinding } = (input ?? {}) as Record<string, unknown>
    if ((channel !== 'web' && channel !== 'ios' && channel !== 'mac') || !this.transport.config[channel] ||
      !Array.isArray(muted) || muted.length > 256 || !muted.every((id) => typeof id === 'string' && /^[\w-]{1,64}$/.test(id))) {
      throw ErrorCode.INVALID_ARGUMENTS('当前推送配置不可用')
    }
    const sub = subscription(channel, address)
    const hash = createHash('sha256').update(channel + ':' + ('token' in sub ? sub.token : sub.endpoint)).digest('hex')
    return this.inbox.source.transaction(async (db) => {
      const session = await db.getRepository(UserSessionEntity).findOne({
        select: { userId: true },
        where: { tokenHash: actor.sessionHash, userId: actor.user.id, expiresAt: Raw((column) => `${column} > UTC_TIMESTAMP(3)`) },
        lock: { mode: 'pessimistic_write' },
      })
      if (!session) {
        throw ErrorCode.UNAUTHENTICATED()
      }
      const previous = await db.createQueryBuilder()
        .select('d.binding_id,d.session_hash')
        .from(devices, 'd')
        .where('d.address_hash=:hash', { hash })
        .setLock('pessimistic_write')
        .getRawOne<{ binding_id: string, session_hash: string }>()
      const settings = { muted: JSON.stringify(muted), subscription: JSON.stringify(sub) }
      if (previous?.session_hash === actor.sessionHash) {
        await db.createQueryBuilder().update(devices).set(settings).where({ address_hash: hash }).execute()
        return previous.binding_id
      }
      const id = randomUUID()
      // An iPhone and iPad may share a session. Replace only this device's old address.
      if (previousBinding) {
        await db.createQueryBuilder()
          .delete()
          .from(devices)
          .where({ binding_id: parseId(previousBinding), session_hash: actor.sessionHash, channel })
          .execute()
      }
      await db.createQueryBuilder().delete().from(devices).where({ address_hash: hash }).execute()
      await db.createQueryBuilder().insert().into(devices).values({
        binding_id: id,
        address_hash: hash,
        user_id: actor.user.id,
        session_hash: actor.sessionHash,
        channel,
        ...settings,
      }).execute()
      return id
    })
  }

  async remove(actor: Actor, id: string) {
    await this.inbox.source.createQueryBuilder()
      .delete()
      .from(devices)
      .where({ binding_id: parseId(id), user_id: actor.user.id, session_hash: actor.sessionHash })
      .execute()
  }

  private lastScan = 0
  async tick() {
    const db = this.inbox.source
    if (Date.now() - this.lastScan > 30000) {
      this.lastScan = Date.now()
      // native-sql: joined delete rechecks session ownership, expiry and account state atomically during cleanup.
      await db.query(`DELETE d FROM ${devices} d LEFT JOIN user_sessions s ON s.token_hash=d.session_hash AND s.user_id=d.user_id
        LEFT JOIN app_users u ON u.id=d.user_id LEFT JOIN account_deactivations a ON a.user_id=d.user_id
        WHERE s.token_hash IS NULL OR s.expires_at<=UTC_TIMESTAMP(3) OR u.id IS NULL OR u.enabled=0 OR a.user_id IS NOT NULL`)
      await db.createQueryBuilder().delete().from(deliveries).where('created_at<UTC_TIMESTAMP(3)-INTERVAL 2 HOUR').execute()
      // Native alarms already have an OS schedule. Web needs reminders even without a live socket.
      const users = await db.createQueryBuilder()
        .select('d.user_id', 'user_id')
        .distinct()
        .from(devices, 'd')
        .where({ channel: 'web' })
        .getRawMany<{ user_id: string }>()
      for (const user of users) {
        await this.inbox.syncReminders(user.user_id).catch(() => {})
      }
    }
    // Separate the snapshot from the ordered insert. A self-joining INSERT SELECT
    // takes conflicting gap locks when several API workers see the same new row.
    const fresh = await activeNotifications(db)
      .select('d.binding_id', 'binding')
      .addSelect('n.id', 'id')
      .addSelect(`(${eligible})`, 'ready')
      .leftJoin(deliveries, 'q', deliveryKey)
      .where('q.binding_id IS NULL')
      .andWhere(recent)
      .orderBy('d.binding_id')
      .addOrderBy('n.id')
      .limit(200)
      .getRawMany<{ binding: string, id: string, ready: number }>()
    if (fresh.length) {
      await db.createQueryBuilder()
        .insert()
        .into(deliveries, ['binding_id', 'notification_id', 'retry_at'])
        .values(fresh.map((row) => ({ binding_id: row.binding, notification_id: row.id, retry_at: row.ready ? new Date() : null })))
        .orIgnore()
        .execute()
    }
    const jobs = await activeNotifications(db)
      .select('q.binding_id,q.notification_id,q.attempts')
      .innerJoin(deliveries, 'q', deliveryKey)
      .where('q.retry_at<=UTC_TIMESTAMP(3)')
      .andWhere(eligible)
      .orderBy('q.retry_at')
      .limit(32)
      .getRawMany<Job>()
    for (let i = 0; i < jobs.length; i += 8) {
      await Promise.all(jobs.slice(i, i + 8).map((job) => this.deliver(job)))
    }
  }

  private async deliver(job: Job) {
    const db = this.inbox.source
    const claim = await db.createQueryBuilder()
      .update(deliveries)
      .set({ retry_at: () => 'UTC_TIMESTAMP(3)+INTERVAL 60 SECOND', attempts: () => 'attempts+1' })
      .where(job)
      .andWhere('retry_at<=UTC_TIMESTAMP(3)')
      .execute()
    if (!claim.affected) {
      return
    }
    const current = await activeNotifications(db)
      .select('d.channel,d.subscription')
      .where('n.id=:notification AND d.binding_id=:binding', { notification: job.notification_id, binding: job.binding_id })
      .andWhere(eligible)
      .getRawOne<Target>()
    if (!current) {
      return
    }
    const sub = typeof current.subscription === 'string' ? JSON.parse(current.subscription) : current.subscription
    const result = await this.transport.send(current.channel, sub, job.notification_id).catch(() => 'retry')
    if (result === 'expired') {
      await db.createQueryBuilder().delete().from(devices).where({ binding_id: job.binding_id }).execute()
    }
    const retry = result === 'retry' && job.attempts < 5 ? new Date(Date.now() + 15000 * 2 ** job.attempts) : null
    await db.createQueryBuilder()
      .update(deliveries)
      .set({ retry_at: retry })
      .where({ ...job, attempts: job.attempts + 1 })
      .execute()
  }
}

export function registerPush(app: FastifyInstance, inbox: NotificationService, principal: (req: FastifyRequest) => Promise<Actor>) {
  const dispatcher = new PushDispatcher(inbox, pushTransport())
  const config = dispatcher.transport.config
  app.get('/api/v1/notifications/push', async (req, reply) => {
    await principal(req)
    reply.header('Cache-Control', 'no-store')
    return { data: config }
  })
  app.post('/api/v1/notifications/push', async (req) => ({ data: await dispatcher.bind(await principal(req), req.body) }))
  app.delete<{ Params: { id: string } }>('/api/v1/notifications/push/:id', async (req, reply) => {
    await dispatcher.remove(await principal(req), req.params.id)
    return reply.code(204).send()
  })
  app.get<{ Params: { id: string } }>('/api/v1/notifications/:id', async (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    return { data: await inbox.detail(await principal(req), parseId(req.params.id), req.headers['x-tbox-client'] === 'ios') }
  })
  if (config.web || config.ios || config.mac) {
    let running: Promise<void> | undefined
    const timer = setInterval(() => {
      running ??= dispatcher.tick().catch(() => app.log.warn('Push dispatch failed')).finally(() => {
        running = undefined
      })
    }, 5000)
    timer.unref()
    app.addHook('onClose', async () => {
      clearInterval(timer)
      await running
    })
  }
}
