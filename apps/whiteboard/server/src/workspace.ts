import type { BackendInvocation, LifecycleRequest } from '@t-box/app-contracts'
import type {
  ApplicationBackend,
  ApplicationSearchContext,
  ApplicationSearchProvider,
} from '@t-box/app-server-sdk'
import type { DataSource } from 'typeorm'
import type { DiagramPort } from './generation.js'
import { fingerprint } from '@t-box/server-foundation/persistence/operations'
import { BoardError, manifest } from '@t-box/whiteboard-contracts'
import { Entry, Owner, Receipt } from './entities.js'
import { generateDiagram } from './generation.js'
import { library } from './library.js'

export class WhiteboardService {
  constructor(
    private readonly source: DataSource,
    private readonly port?: (r: BackendInvocation) => DiagramPort | undefined,
  ) {}

  private async active({
    subject,
    generation,
    releaseId,
  }: Pick<BackendInvocation, 'subject' | 'generation' | 'releaseId'>) {
    if (!(await this.source.getRepository(Owner).existsBy({ subject, generation, releaseId, active: true }))) {
      throw BoardError.BOARD_ACCESS()
    }
  }

  searchProvider(): ApplicationSearchProvider {
    const owned = async (context: ApplicationSearchContext) => {
      context.signal.throwIfAborted()
      await this.active(context)
      return this.source
        .createQueryBuilder(Entry, 'doc')
        .where('doc.subject=:subject AND doc.deleted=0', { subject: context.subject })
    }
    return {
      appId: manifest.id,
      permission: 'whiteboard.list',
      find: async (query, limit, context) =>
        (await owned(context))
          .select('doc.id', 'id')
          .addSelect('doc.title', 'title')
          .andWhere('LOCATE(:query,doc.searchable)>0', { query })
          .orderBy('doc.updated', 'DESC')
          .take(limit)
          .getRawMany<{ id: string, title: string }>(),
      resolve: async (id, context) =>
        (await (await owned(context)).andWhere('doc.id=:id', { id }).getExists())
          ? { boardId: id }
          : undefined,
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
          throw BoardError.BOARD_CONFLICT()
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
          (!owner.active || (owner.releaseId !== releaseId && r.action !== 'update')))
      ) {
        throw BoardError.BOARD_ACCESS()
      }
      await db.update(Owner, { subject }, { generation, releaseId, active: r.action !== 'uninstall' })
      const response = { appId: r.appId, generation, action: r.action }
      await db.insert(Receipt, { subject, key, hash, response })
      return { status: 'completed' as const, receipt: response }
    })
  }

  backend(): ApplicationBackend {
    return {
      lifecycle: async (r) => (await this.lifecycle(r, false))!,
      operation: (r) => this.lifecycle(r, true),
      invoke: async (r, signal) => {
        if (r.appId !== manifest.id) {
          throw BoardError.BOARD_ACCESS()
        }
        signal?.throwIfAborted()
        if (r.method === 'eligibility' || r.method === 'generate') {
          await this.active(r)
          const port = this.port?.(r)
          if (r.method === 'eligibility') {
            return { available: !!port && (await port.available().catch(() => false)) }
          }
          if (!port) {
            throw BoardError.BOARD_UNAVAILABLE()
          }
          const result = await generateDiagram(port, r, signal)
          signal?.throwIfAborted()
          await this.active(r)
          return result
        }
        return this.source.transaction(async (db) => {
          const owner = await db.findOne(Owner, {
            where: { subject: r.subject },
            lock: { mode: ['save', 'upload'].includes(r.method) ? 'pessimistic_write' : 'pessimistic_read' },
          })
          signal?.throwIfAborted()
          if (!owner?.active || owner.generation !== r.generation || owner.releaseId !== r.releaseId) {
            throw BoardError.BOARD_ACCESS()
          }
          return library(db, r)
        })
      },
    }
  }
}
