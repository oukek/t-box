import type { ApplicationFileContent } from '@t-box/app-contracts'
import type { Actor } from '@t-box/app-server-sdk'
import type { EntityManager } from 'typeorm'
import type { ApplicationPlatform } from '../application-platform/service.js'
import type { ResourceService } from './service.js'
import { validId } from '@t-box/app-contracts'
import { AppUserEntity } from '@t-box/server-foundation/persistence/identity-entities'
import { ResourceEntity } from '@t-box/server-foundation/persistence/resource-entity'
import { isoTime } from '@t-box/server-foundation/time'
import { parseId } from '@t-box/server-foundation/validation'
import { IsNull, LessThan } from 'typeorm'
import { ApplicationFileGrantEntity, ApplicationInstallationEntity } from '../db/records/applications-entities.js'
import { ErrorCode } from '../error-codes.js'

/** Installation-scoped grants, independent of an application's business resources. */
export class ApplicationFiles {
  constructor(
    readonly applications: ApplicationPlatform,
    readonly resources: ResourceService,
  ) {}

  async context(actor: Actor, appId: string) {
    if (!validId(appId)) {
      throw ErrorCode.INVALID_APP_ID()
    }
    const { installation } = await this.applications.assertActive(
      actor.user.id,
      appId,
    )
    if (!installation.grants.includes('files')) {
      throw ErrorCode.APP_PERMISSION_REQUIRED.forbidden()
    }
    return installation.generation
  }

  async upload(actor: Actor, appId: string, name: string, bytes: Buffer, signal?: AbortSignal) {
    const generation = await this.context(actor, appId)
    const file = await this.resources.create(
      actor,
      name,
      bytes,
      'uploaded',
      true,
      undefined,
      signal,
    )
    await this.grantCreatedResource(actor, appId, generation, file.id)
    return file
  }

  async grantCreatedResource(actor: Actor, appId: string, generation: number, resourceId: string) {
    await this.grant(actor, appId, generation, resourceId)
  }

  /** Host-only. Never expose historical resource IDs to an application before consent. */
  async retained(actor: Actor, appId: string, after?: string) {
    const generation = await this.context(actor, appId)
    const rows = await this.resources.source.getRepository(ResourceEntity)
      .createQueryBuilder('r')
      .select(['r.id', 'r.name', 'r.size', 'r.created_at'])
      .where('r.user_id = :user AND r.deleted_at IS NULL AND r.id > :after', { user: actor.user.id, after: after === undefined ? '' : parseId(after) })
      .andWhere('EXISTS (SELECT 1 FROM application_file_grants g WHERE g.user_id = r.user_id AND g.app_id = :appId AND g.resource_id = r.id AND g.generation < :generation)', { appId, generation })
      .andWhere('NOT EXISTS (SELECT 1 FROM application_file_grants g WHERE g.user_id = r.user_id AND g.app_id = :appId AND g.resource_id = r.id AND g.generation = :generation)')
      .orderBy('r.id', 'ASC')
      .limit(31)
      .getMany()
    if (await this.context(actor, appId) !== generation) {
      throw ErrorCode.APP_RUNTIME_EXPIRED()
    }
    const items = rows.slice(0, 30).map(({ id, name, size, created_at }) => ({ id, name, size, createdAt: isoTime(created_at) }))
    return { generation, items, next: rows.length > 30 ? items.at(-1)?.id : undefined }
  }

  async restore(actor: Actor, appId: string, generation: number, resourceId: string) {
    if (await this.context(actor, appId) !== generation) {
      throw ErrorCode.APP_RUNTIME_EXPIRED()
    }
    await this.grant(actor, appId, generation, parseId(resourceId), true)
  }

  async committed(actor: Actor, appId: string, generation: number, id: string) {
    const exists = await this.resources.source.getRepository(ApplicationFileGrantEntity)
      .existsBy({ user_id: actor.user.id, app_id: appId, generation, resource_id: id })
    return exists ? this.resources.get(actor, id) : undefined
  }

  async commitUpload(actor: Actor, appId: string, generation: number, id: string, name: string, content: Buffer, signal: AbortSignal, finish?: (db: EntityManager) => Promise<void>) {
    try {
      return await this.resources.create(actor, name, content, 'uploaded', true, undefined, signal, async (db) => {
        await this.insertGrant(db, actor, appId, generation, id)
        await finish?.(db)
      }, id)
    } catch (error) {
      if (await this.context(actor, appId) === generation) {
        const winner = await this.committed(actor, appId, generation, id)
        if (winner) {
          return winner
        }
      }
      throw error
    }
  }

  private async grant(actor: Actor, appId: string, generation: number, resourceId: string, restore = false) {
    await this.resources.source.transaction((db) => this.insertGrant(db, actor, appId, generation, resourceId, restore))
  }

  private async insertGrant(db: EntityManager, actor: Actor, appId: string, generation: number, resourceId: string, restore = false) {
    // Match application lifecycle lock order: user, then installation. Network
    // upload is already complete, so neither lock spans object storage I/O.
    await db
      .getRepository(AppUserEntity)
      .findOne({
        select: { id: true },
        where: { id: actor.user.id },
        lock: { mode: 'pessimistic_write' },
      })
    const installation = await db
      .getRepository(ApplicationInstallationEntity)
      .findOne({
        select: {
          user_id: true,
          generation: true,
          status: true,
          grants: true,
        },
        where: { user_id: actor.user.id, app_id: appId },
        lock: { mode: 'pessimistic_write' },
      })
    if (
      !installation ||
      installation.status !== 'active' ||
      installation.generation !== generation
    ) {
      throw ErrorCode.APP_RUNTIME_EXPIRED()
    }
    if (
      !Array.isArray(installation.grants) ||
      !installation.grants.includes('files')
    ) {
      throw ErrorCode.APP_PERMISSION_REQUIRED.forbidden()
    }
    if (restore) {
      const grants = db.getRepository(ApplicationFileGrantEntity)
      const scope = { user_id: actor.user.id, app_id: appId, resource_id: resourceId }
      const resource = await db.getRepository(ResourceEntity).findOne({
        select: { id: true },
        where: { user_id: actor.user.id, id: resourceId, deleted_at: IsNull() },
        lock: { mode: 'pessimistic_read' },
      })
      if (!resource || !await grants.existsBy({ ...scope, generation: LessThan(generation) })) {
        throw ErrorCode.FILE_NOT_FOUND()
      }
      if (await grants.existsBy({ ...scope, generation })) {
        return
      }
    }
    await db.getRepository(ApplicationFileGrantEntity).insert({
      user_id: actor.user.id,
      app_id: appId,
      generation,
      resource_id: resourceId,
    })
  }

  async read(
    actor: Actor,
    appId: string,
    resourceId: string,
  ): Promise<ApplicationFileContent> {
    const generation = await this.context(actor, appId)
    const grant = await this.resources.source
      .getRepository(ApplicationFileGrantEntity)
      .findOne({
        select: { resource_id: true },
        where: {
          user_id: actor.user.id,
          app_id: appId,
          generation,
          resource_id: parseId(resourceId),
        },
      })
    if (!grant) {
      throw ErrorCode.FILE_NOT_FOUND()
    }
    const { resource, bytes } = await this.resources.bytes(actor, resourceId)
    if ((await this.context(actor, appId)) !== generation) {
      throw ErrorCode.APP_RUNTIME_EXPIRED()
    }
    return { file: resource, base64: bytes.toString('base64') }
  }
}
