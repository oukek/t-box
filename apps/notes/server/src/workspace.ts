import type { LifecycleRequest } from '@t-box/app-contracts'
import type { ApplicationBackend, ApplicationSearchContext, ApplicationSearchProvider } from '@t-box/app-server-sdk'
import type { DataSource } from 'typeorm'
import {
  NotesError,
  validate,
} from '@t-box/notes-contracts'
import { fingerprint } from '@t-box/server-foundation/persistence/operations'
import { MoreThan } from 'typeorm'
import { Entry, Owner, Receipt } from './entities.js'
import { notePreview } from './preview.js'

export class NotesService {
  constructor(private readonly source: DataSource) {}

  searchProvider(): ApplicationSearchProvider {
    const ownedNotes = async ({ subject, releaseId, generation, signal }: ApplicationSearchContext) => {
      signal.throwIfAborted()
      if (!await this.source.getRepository(Owner).existsBy({ subject, releaseId, generation, active: true })) {
        throw NotesError.NOTES_INSTALLATION()
      }
      return this.source.getRepository(Entry).createQueryBuilder('note').where('note.subject = :subject', { subject }).andWhere('JSON_UNQUOTE(JSON_EXTRACT(note.item, \'$.kind\')) = \'note\'').andWhere('JSON_UNQUOTE(JSON_EXTRACT(note.item, \'$.deleted\')) = \'false\'')
    }
    return {
      appId: 'notes',
      permission: 'notes.list',
      find: async (query, limit, context) => {
        const term = query.toLowerCase()
        // Select titles only. Body text is searched in the database and never sent to the host.
        const rows = await (await ownedNotes(context))
          .select('note.id', 'id')
          .addSelect('JSON_UNQUOTE(JSON_EXTRACT(note.item, \'$.title\'))', 'title')
          .andWhere(`(LOCATE(:term, LOWER(JSON_UNQUOTE(JSON_EXTRACT(note.item, '$.title')))) > 0
            OR EXISTS (SELECT 1 FROM JSON_TABLE(note.item, '$.blocks[*]' COLUMNS (body TEXT PATH '$.text')) AS block
              WHERE LOCATE(:term, LOWER(block.body)) > 0))`, { term })
          .orderBy('note.updated', 'DESC')
          .addOrderBy('note.id', 'ASC')
          .limit(limit)
          .getRawMany<{ id: string, title: string }>()
        return rows.map(({ id, title }) => ({ id, title: title || '无标题备忘录' }))
      },
      resolve: async (id, context) => (await (await ownedNotes(context)).andWhere('note.id = :id', { id }).getExists()) ? { noteId: id } : undefined,
    }
  }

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
          throw NotesError.NOTES_CONFLICT()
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
        throw NotesError.NOTES_INSTALLATION()
      }
      await db.update(
        Owner,
        { subject },
        { generation, releaseId, active: r.action !== 'uninstall' },
      )
      const response = { appId: r.appId, generation, action: r.action }
      await db.insert(Receipt, { subject, key, hash, response })
      return { status: 'completed' as const, receipt: response }
    })
  }

  backend(): ApplicationBackend {
    return {
      lifecycle: async (r) => (await this.lifecycle(r, false))!,
      operation: (r) => this.lifecycle(r, true),
      invoke: (r) =>
        this.source.transaction(async (db) => {
          const subject = r.subject
          const owner = await db.findOne(Owner, {
            where: { subject },
            lock: {
              mode:
                r.method === 'list' ? 'pessimistic_read' : 'pessimistic_write',
            },
          })
          if (
            r.appId !== 'notes' ||
            !owner?.active ||
            owner.generation !== r.generation ||
            owner.releaseId !== r.releaseId
          ) {
            throw NotesError.NOTES_INSTALLATION()
          }
          const args = r.arguments as Record<string, unknown>
          if (r.method === 'list') {
            if (args.version !== undefined && args.version !== owner.version) {
              throw NotesError.NOTES_CONFLICT()
            }
            if (args.preview === 'titles' || args.preview === 'read') {
              return notePreview(db, subject, args, owner.version)
            }
            const cursor = typeof args.cursor === 'string' ? args.cursor : ''
            if (!cursor && args.knownVersion === owner.version) {
              return {
                unchanged: true,
                version: owner.version,
                rows: [],
                next: null,
              }
            }
            const batch = await db.find(Entry, {
              where: { subject, id: MoreThan(cursor) },
              order: { id: 'ASC' },
              take: 51,
            })
            const rows = []
            const encoder = new TextEncoder()
            let bytes = 0
            for (const { item, revision, updated } of batch.slice(0, 50)) {
              const record = {
                item,
                revision,
                updated,

              }
              bytes += encoder.encode(JSON.stringify(record)).byteLength
              if (rows.length && bytes > 500000) {
                break
              }
              rows.push(record)
            }
            return {
              rows,
              next:
                batch.length > rows.length ? batch[rows.length - 1]!.id : null,
              version: owner.version,
            }
          }
          if (r.method !== 'save' && r.method !== 'purge') {
            throw NotesError.NOTES_INVALID()
          }
          const key = fingerprint([r.method, r.invocationId])
          const hash = fingerprint(args)
          const prior = await db.findOneBy(Receipt, { subject, key })
          if (prior) {
            if (prior.hash !== hash) {
              throw NotesError.NOTES_CONFLICT()
            }
            return prior.response
          }
          if (r.method === 'purge') {
            if (typeof args.id !== 'string' || !Number.isSafeInteger(args.revision) || Number(args.revision) < 1) {
              throw NotesError.NOTES_INVALID()
            }
            const entry = await db.findOneBy(Entry, { subject, id: args.id })
            if (entry && (entry.revision !== args.revision || entry.item.kind !== 'note' || !entry.item.deleted)) {
              throw NotesError.NOTES_CONFLICT('笔记状态已变化，请重新读取后再操作')
            }
            if (entry) {
              await db.delete(Entry, { subject, id: entry.id })
              await db.increment(Owner, { subject }, 'version', 1)
            }
            const response = { id: args.id }
            await db.insert(Receipt, { subject, key, hash, response })
            return response
          }
          const item = validate(args.item)
          const old = await db.findOneBy(Entry, { subject, id: item.id })
          if (
            (old?.revision ?? 0) !== args.revision ||
            (old && old.item.kind !== item.kind)
          ) {
            throw NotesError.NOTES_CONFLICT()
          }
          if (item.kind === 'note' && item.folder) {
            const folder = await db.findOneBy(Entry, { subject, id: item.folder })
            if (folder?.item.kind !== 'folder') {
              throw NotesError.NOTES_INVALID('文件夹不存在')
            }
          }
          const revision = (old?.revision ?? 0) + 1
          const updated = new Date().toISOString()
          await db.save(Entry, {
            subject,
            id: item.id,
            revision,
            updated,
            item,
          })
          await db.increment(Owner, { subject }, 'version', 1)
          const response = { revision, updated }
          await db.insert(Receipt, { subject, key, hash, response })
          return response
        }),
    }
  }
}
