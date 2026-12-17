import type { ApplicationWriteAction } from '@t-box/app-server-sdk'
import type { DataSource, EntityManager } from 'typeorm'
import type { ApplicationPlatform } from './service.js'
import { mutateApplication } from '@t-box/server-foundation/persistence/operations'
import { In } from 'typeorm'
import { ApplicationInstallationEntity } from '../db/records/applications-entities.js'
import { ErrorCode } from '../error-codes.js'

interface Binding {
  appId: string
  releaseId: string
  generation: number
}

export class WriteActions {
  private readonly handlers = new Map<string, ApplicationWriteAction<EntityManager>>()

  constructor(private readonly platform: ApplicationPlatform, private readonly db: DataSource) {}

  register(handler: ApplicationWriteAction<EntityManager>) {
    const key = this.key(handler.appId, handler.actionId, handler.version)
    if (this.handlers.has(key)) {
      throw ErrorCode.INTERNAL_DUPLICATE_WRITE_ACTION(`Duplicate write action ${key}`)
    }
    this.handlers.set(key, handler)
  }

  private key(appId: string, id: string, version: number) {
    return JSON.stringify([appId, id, version])
  }

  supports(appId: string, id: string, version: number) {
    return this.handlers.has(this.key(appId, id, version))
  }

  async execute(userId: string, caller: Binding, target: Binding & { id: string, version: number }, args: Record<string, unknown>, key: string, signal: AbortSignal) {
    signal.throwIfAborted()
    const handler = this.handlers.get(this.key(target.appId, target.id, target.version))
    if (!handler) {
      throw ErrorCode.APP_PERMISSION_DENIED()
    }
    const bindings = [caller, target]
    const apps = await Promise.all(bindings.map((binding) => this.platform.assertActive(userId, binding.appId, binding)))
    const scope = [caller.appId, caller.generation, target.generation, target.id, target.version]
    return mutateApplication(this.db, userId, target.appId, JSON.stringify(['cross', ...scope]), key, args, async (transaction) => {
      signal.throwIfAborted()
      const result = await handler.execute(args, { userId, transaction, signal })
      signal.throwIfAborted()
      return result ?? null
    }, async (transaction) => {
      const rows = await transaction.getRepository(ApplicationInstallationEntity).find({
        where: { user_id: userId, app_id: In(bindings.map((item) => item.appId)) },
        order: { app_id: 'ASC' },
        lock: { mode: 'pessimistic_write' },
      })
      signal.throwIfAborted()
      for (const { release, installation } of apps) {
        const row = rows.find((item) => item.app_id === release.appId)
        const grants = typeof row?.grants === 'string' ? JSON.parse(row.grants) : row?.grants
        if (!Array.isArray(grants) || !row || row.status !== 'active' || row.release_id !== release.releaseId || row.generation !== installation.generation || !release.permissions.every((permission) => grants.includes(permission))) {
          throw ErrorCode.APP_PERMISSION_DENIED()
        }
      }
    })
  }
}
