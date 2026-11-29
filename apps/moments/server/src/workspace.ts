import type { LifecycleRequest } from '@t-box/app-contracts'
import type { ApplicationBackend } from '@t-box/app-server-sdk'
import type { Item, SharedPage } from '@t-box/moments-contracts'
import type { DataSource, EntityManager } from 'typeorm'
import { MomentsError, validateItem, validId } from '@t-box/moments-contracts'
import { fingerprint } from '@t-box/server-foundation/persistence/operations'
import { In, MoreThan } from 'typeorm'
import { Entry, Owner, Receipt, Share } from './entities.js'

export class MomentsService {
  constructor(private readonly source: DataSource) {}
  private async lifecycle(r: LifecycleRequest, statusOnly: boolean) {
    const { subject, generation, releaseId } = r
    const key = fingerprint(['install', r.operationId])
    const hash = fingerprint(r)
    return this.source.transaction(async (db) => {
      if (!statusOnly) {
        await db
          .createQueryBuilder()
          .insert()
          .into(Owner)
          .values({ subject, generation: 0, releaseId: '', active: false })
          .orIgnore()
          .execute()
      }
      const owner = await db.findOne(Owner, {
        where: { subject },
        lock: { mode: 'pessimistic_write' },
      })
      const prior = await db.findOneBy(Receipt, { subject, key })
      if (prior) {
        if (prior.hash !== hash) {
          throw MomentsError.MOMENTS_CONFLICT()
        }
        return { status: 'completed' as const, receipt: prior.response }
      }
      if (statusOnly) {
        return null
      }
      if (
        !owner ||
        generation < owner.generation ||
        (generation > owner.generation && r.action !== 'install') ||
        (generation === owner.generation &&
          (!owner.active ||
            (owner.releaseId !== releaseId && r.action !== 'update')))
      ) {
        throw MomentsError.MOMENTS_INSTALLATION()
      }
      await db.update(
        Owner,
        { subject },
        { generation, releaseId, active: r.action !== 'uninstall' },
      )
      if (r.action === 'uninstall') {
        await db.delete(Share, { subject })
      }
      const response = { appId: r.appId, generation, action: r.action }
      await db.insert(Receipt, { subject, key, hash, response })
      return { status: 'completed' as const, receipt: response }
    })
  }

  async readShare(code: unknown, index: unknown): Promise<SharedPage> {
    return this.source.transaction('REPEATABLE READ', (db) =>
      this.readPage(db, code, index))
  }

  private async readPage(
    db: EntityManager,
    code: unknown,
    index: unknown,
  ): Promise<SharedPage> {
    if (
      typeof code !== 'string' ||
      !/^[a-f0-9]{32}$/.test(code) ||
      typeof index !== 'number' ||
      !Number.isSafeInteger(index) ||
      index < 0
    ) {
      throw MomentsError.MOMENTS_SHARE_UNAVAILABLE()
    }
    const share = await db.findOneBy(Share, { digest: fingerprint(code) })
    if (!share || share.expires <= new Date().toISOString()) {
      throw MomentsError.MOMENTS_SHARE_UNAVAILABLE()
    }
    const ref = share.entries[index]
    if (!ref) {
      throw MomentsError.MOMENTS_SHARE_UNAVAILABLE()
    }
    const target = await db.findOneBy(Entry, {
      subject: share.subject,
      id: share.target,
    })
    if (!target || target.revision !== share.revision || target.item.locked) {
      throw MomentsError.MOMENTS_SHARE_UNAVAILABLE()
    }
    const row =
      ref.id === target.id
        ? target
        : await db.findOneBy(Entry, { subject: share.subject, id: ref.id })
    if (
      !row ||
      row.revision !== ref.revision ||
      row.item.locked ||
      row.item.content.kind !== 'note'
    ) {
      throw MomentsError.MOMENTS_SHARE_UNAVAILABLE()
    }
    return {
      title:
        target.item.content.kind === 'story'
          ? target.item.content.title
          : '生活片段',
      count: share.entries.length,
      note: { ...row.item.content, person: '', place: '' },
    }
  }

  backend(): ApplicationBackend {
    return {
      lifecycle: async (r) => (await this.lifecycle(r, false))!,
      operation: (r) => this.lifecycle(r, true),
      invoke: (r) =>
        this.source.transaction(async (db) => {
          const { subject } = r
          const owner = await db.findOne(Owner, {
            where: { subject },
            lock: {
              mode:
                r.method === 'list' ? 'pessimistic_read' : 'pessimistic_write',
            },
          })
          if (
            r.appId !== 'moments' ||
            !owner?.active ||
            owner.generation !== r.generation ||
            owner.releaseId !== r.releaseId
          ) {
            throw MomentsError.MOMENTS_INSTALLATION()
          }
          const args = r.arguments as Record<string, unknown>
          if (r.method === 'list') {
            if (args.version !== undefined && owner.version !== args.version) {
              throw MomentsError.MOMENTS_CONFLICT()
            }
            const batch = await db.find(Entry, {
              where: {
                subject,
                id: MoreThan(
                  typeof args.cursor === 'string' ? args.cursor : '',
                ),
              },
              order: { id: 'ASC' },
              take: 4,
            })
            const rows = []
            let size = 0
            for (const { item, revision } of batch) {
              const bytes = new TextEncoder().encode(
                JSON.stringify(item),
              ).length
              if (rows.length && size + bytes > 840000) {
                break
              }
              size += bytes
              rows.push({ item, revision })
            }
            return {
              rows,
              version: owner.version,
              next:
                rows.length < batch.length || batch.length === 4
                  ? rows.at(-1)?.item.id
                  : null,
            }
          }
          if (r.method === 'read') {
            return this.readPage(db, args.code, args.index ?? 0)
          }
          const key = fingerprint([r.method, r.invocationId])
          const hash = fingerprint(args)
          const prior = await db.findOneBy(Receipt, { subject, key })
          if (prior) {
            if (prior.hash !== hash) {
              throw MomentsError.MOMENTS_CONFLICT()
            }
            return prior.response
          }
          let response: { revision?: number, expires?: string, code?: string } =
            {}
          if (r.method === 'save') {
            const item = args.item as Item
            try {
              validateItem(item)
            } catch {
              throw MomentsError.MOMENTS_INVALID('内容过长或格式不正确，请减少照片或文字',
              )
            }
            const old = await db.findOneBy(Entry, { subject, id: item.id })
            if (
              (old?.revision ?? 0) !== args.revision ||
              (old && old.item.kind !== item.kind)
            ) {
              throw MomentsError.MOMENTS_CONFLICT()
            }
            if (
              !item.locked &&
              item.content.kind === 'story' &&
              item.content.entries.length
            ) {
              const found = await db.findBy(Entry, {
                subject,
                id: In(item.content.entries),
              })
              if (
                found.length !== item.content.entries.length ||
                found.some((row) => row.item.kind !== 'note')
              ) {
                throw MomentsError.MOMENTS_CONFLICT()
              }
            }
            const revision = (old?.revision ?? 0) + 1
            await db.save(Entry, {
              subject,
              id: item.id,
              item,
              revision,
              created: old?.created ?? new Date().toISOString(),
            })
            await db.increment(Owner, { subject }, 'version', 1)
            response = { revision }
          } else if (r.method === 'share' || r.method === 'revoke') {
            if (!validId(args.id)) {
              throw MomentsError.MOMENTS_SHARE_UNAVAILABLE()
            }
            await db.delete(Share, { subject, target: args.id })
            if (r.method === 'share') {
              const target = await db.findOneBy(Entry, { subject, id: args.id })
              if (
                !target ||
                target.item.locked ||
                target.revision !== args.revision
              ) {
                throw MomentsError.MOMENTS_CONFLICT()
              }
              const code = crypto.randomUUID().replaceAll('-', '')
              const c = target.item.content
              const records =
                c.kind === 'note'
                  ? [target]
                  : c.entries.length
                    ? await db.findBy(Entry, { subject, id: In(c.entries) })
                    : []
              const entries = records
                .flatMap((row) =>
                  !row.item.locked && row.item.content.kind === 'note'
                    ? [
                        {
                          id: row.id,
                          revision: row.revision,
                          date: row.item.content.first.date,
                        },
                      ]
                    : [],
                )
                .sort(
                  (a, b) =>
                    a.date.localeCompare(b.date) || a.id.localeCompare(b.id),
                )
                .map(({ id, revision }) => ({ id, revision }))
              if (!entries.length) {
                throw MomentsError.MOMENTS_INVALID('没有可分享的普通片段',
                )
              }
              const expires = new Date(Date.now() + 7 * 86400000).toISOString()
              await db.insert(Share, {
                digest: fingerprint(code),
                subject,
                target: target.id,
                revision: target.revision,
                entries,
                expires,
              })
              response = { expires, code }
            }
          } else {
            throw MomentsError.MOMENTS_INVALID('未知操作')
          }
          await db.insert(Receipt, { subject, key, hash, response })
          return response
        }),
    }
  }
}
