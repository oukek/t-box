import type {
  ApplicationPublicationEvent,
  AppRelease,
  ManagedApplication,
  ManagedRelease,
} from '@t-box/app-contracts'
import type { DataSource, EntityManager } from 'typeorm'
import type { ApplicationPlatform } from './service.js'
import { createHash, randomUUID } from 'node:crypto'
import {
  publicationColors,
  validApplicationIcon,
  validateRelease,
  validateUpdatePrompt,
  validId,
} from '@t-box/app-contracts'
import { jsonDocument } from '@t-box/server-foundation/persistence/columns'
import { isoTime } from '@t-box/server-foundation/time'
import {
  applicationBootstrapArtifacts,
  applicationSettings,
} from '../config.js'
import {
  ApplicationBuildImportEntity,
  ApplicationPublicationEventEntity,
  ApplicationRegistryEntity,
  ApplicationReleaseEntity,
} from '../db/records/applications-entities.js'
import { ErrorCode } from '../error-codes.js'
import { ApplicationArtifacts } from './artifacts.js'
import { isDevelopmentRelease } from './release-source.js'

const hash = (v: unknown) =>
  createHash('sha256').update(JSON.stringify(v)).digest('hex')
const json = <T>(v: unknown): T =>
  typeof v === 'string' ? JSON.parse(v) : (v as T)
const fail = (message: string): never => {
  throw ErrorCode.INVALID_APP_PUBLICATION(message)
}
const text = (v: unknown, label: string, max: number) => {
  if (typeof v !== 'string' || !v.trim() || v.length > max) {
    fail(`${label}无效`)
  }
  return (v as string).trim()
}
export const validVersion = (v: unknown): v is string =>
  typeof v === 'string' &&
  v.length <= 48 &&
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[a-z0-9]+(?:[.-][a-z0-9]+)*)?$/i.test(
    v,
  )
function untouchedSeed(row: { release_id: string, status: string, revision: number, submitted_by?: string | null, submitted_at?: string | null, published_at?: string | null }, release: AppRelease) {
  const prefix = release.appId + '-' + release.manifest.version + '-'
  return release.runtime.type === 'web' && row.status === 'submitted' && row.revision === 1 &&
    !row.submitted_by && !row.submitted_at && !row.published_at &&
    row.release_id.startsWith(prefix) && /^[a-f0-9]{20}$/.test(row.release_id.slice(prefix.length))
}
export interface BuildImport {
  sha256: string
  objectUrl: string
  source: { repository: string, commit: string, runId: string }
  credentialId: string
}
export class ApplicationPublishing {
  readonly origin: string
  readonly delivery = applicationSettings().delivery
  constructor(
    private readonly source: DataSource,
    private readonly platform: ApplicationPlatform,
    readonly artifacts = new ApplicationArtifacts(),
    origin = applicationSettings().origin,
  ) {
    const url = new URL(origin)
    if (
      url.username ||
      url.password ||
      url.hash ||
      url.search ||
      url.pathname !== '/' ||
      !['https:', 'http:'].includes(url.protocol) ||
      (url.protocol === 'http:' &&
        !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) ||
        (process.env.NODE_ENV === 'production' && url.protocol !== 'https:')
    ) {
      throw ErrorCode.INTERNAL_APP_ARTIFACT_ORIGIN_MUST_BE_A_SEPARATE_HTTPS_ORIGIN_IN_PRODUCTION()
    }
    this.origin = url.origin
  }

  async artifactList(appId: string) {
    if (!this.artifacts.remote) {
      return this.artifacts.list(appId)
    }
    const rows = await this.source
      .getRepository(ApplicationReleaseEntity)
      .find({ select: { definition: true }, where: { app_id: appId } })
    const digests = rows.flatMap((row: { definition: AppRelease | string }) => {
      const release = json<AppRelease>(row.definition)
      return release.runtime.type === 'web' && !isDevelopmentRelease(release)
        ? [release.runtime.integrity.slice(7)]
        : []
    })
    const bootstrap = applicationBootstrapArtifacts()[appId]
    return this.artifacts.list(
      appId,
      bootstrap ? [...digests, bootstrap] : digests,
    )
  }

  private async audit(
    db: EntityManager,
    appId: string,
    releaseId: string,
    action: string,
    actor: string,
    detail: unknown,
  ) {
    await db.getRepository(ApplicationPublicationEventEntity).insert({
      id: randomUUID(),
      app_id: appId,
      release_id: releaseId,
      action,
      administrator_id: actor,
      detail: jsonDocument(detail),
      created_at: () => 'UTC_TIMESTAMP(3)',
    })
  }

  private describeReadiness(release: AppRelease): ManagedRelease['readiness'] {
    if (isDevelopmentRelease(release)) {
      return {
        ready: false,
        development: true,
        reason: '开发预览，尚未绑定正式构建产物；请先构建并提交发布版本',
      }
    }
    if (
      release.backend.type !== 'none' &&
      !this.platform.hasBackend(release.backend.binding)
    ) {
      return { ready: false, reason: '该后端绑定尚未部署，不能发布' }
    }
    if (release.runtime.type === 'shell') {
      const deployed = this.platform.deployedRelease(release.appId)
      if (
        !deployed ||
        deployed.runtime.type !== 'shell' ||
        deployed.manifest.version !== release.manifest.version
      ) {
        return {
          ready: false,
          reason: '此版本页面内置在宿主中，请先部署对应版本的宿主和 API',
        }
      }
      return { ready: true, reason: '随宿主发布的内置页面' }
    }
    const digest = release.runtime.integrity.slice(7)
    if (
      release.runtime.entryUrl !== `${this.origin}/${release.appId}/${digest}/`
    ) {
      return {
        ready: false,
        reason: '此版本使用其他产物服务地址；草稿可重新选择产物，已锁定版本需提交新版本',
      }
    }
    return { ready: false, pendingVerification: true, reason: '提交或发布时校验构建产物' }
  }

  async readiness(release: AppRelease) {
    const status = this.describeReadiness(release)
    if (!status.pendingVerification || release.runtime.type !== 'web') {
      return status
    }
    try {
      await this.artifacts.verify(release.appId, release.runtime.integrity.slice(7))
      return { ready: true, reason: '构建产物及文件摘要已校验' }
    } catch (e) {
      return {
        ready: false,
        reason: e instanceof Error ? e.message : '构建产物校验失败',
      }
    }
  }

  async list(): Promise<ManagedApplication[]> {
    await this.platform.initialize()
    const applications = await this.source
      .getRepository(ApplicationRegistryEntity)
      .find({
        select: { app_id: true, kind: true },
        order: { created_at: 'ASC', app_id: 'ASC' },
      })
    const rows = await this.source
      .getRepository(ApplicationReleaseEntity)
      .find({
        select: {
          release_id: true,
          app_id: true,
          definition: true,
          created_at: true,
          status: true,
          revision: true,
          release_notes: true,
          submitted_at: true,
          submitted_by: true,
          published_at: true,
        },
        order: { created_at: 'DESC', release_id: 'DESC' },
      })
    const byApplication = new Map<string, ManagedApplication>()
    for (const app of applications) {
      byApplication.set(app.app_id, { appId: app.app_id, kind: app.kind, currentReleaseId: null, releases: [] })
    }
    // Older deployments registered an untouched candidate per artifact digest.
    // Keep explicit submissions and history; show the newest seed only when it
    // is the sole source for that app/version.
    const preferred = new Map<string, { id: string, seed: boolean }>()
    const redundantSeeds = new Set<string>()
    for (const row of rows) {
      const release = json<AppRelease>(row.definition)
      if (release.runtime.type !== 'web' || isDevelopmentRelease(release)) {
        continue
      }
      const key = release.appId + '/' + release.manifest.version
      const seed = untouchedSeed(row, release)
      const previous = preferred.get(key)
      if (previous && seed) {
        redundantSeeds.add(row.release_id)
      } else {
        if (previous?.seed) {
          redundantSeeds.add(previous.id)
        }
        preferred.set(key, { id: row.release_id, seed })
      }
    }
    for (const row of rows) {
      const app = byApplication.get(row.app_id)
      if (!app || redundantSeeds.has(row.release_id)) {
        continue
      }
      const release = { ...json<AppRelease>(row.definition), kind: app.kind }
      app.releases.push({
        release,
        status: row.status,
        revision: Number(row.revision),
        releaseNotes: row.release_notes || '',
        createdAt: isoTime(row.created_at),
        submittedAt: row.submitted_at ? isoTime(row.submitted_at) : null,
        publishedAt: row.published_at ? isoTime(row.published_at) : null,
        readiness: this.describeReadiness(release),
      })
      if (row.status === 'published' && !app.currentReleaseId) {
        app.currentReleaseId = release.releaseId
      }
    }
    return [...byApplication.values()]
  }

  async events(appId: string): Promise<ApplicationPublicationEvent[]> {
    if (!validId(appId)) {
      fail('应用标识无效')
    }
    const rows: ApplicationPublicationEvent[] = await this.source
      .getRepository(ApplicationPublicationEventEntity)
      .find({
        select: {
          id: true,
          app_id: true,
          release_id: true,
          action: true,
          administrator_id: true,
          created_at: true,
        },
        where: { app_id: appId },
        order: { created_at: 'DESC', id: 'DESC' },
        take: 100,
      })
      .then((rows) =>
        rows.map((row) => ({
          id: row.id,
          appId: row.app_id,
          releaseId: row.release_id,
          action: row.action,
          administratorId: row.administrator_id,
          createdAt: row.created_at,
        })),
      )
    return rows.map((row) => ({ ...row, createdAt: isoTime(row.createdAt) }))
  }

  /** Trusted local operator command only; never exposed as an HTTP build/execute endpoint. */
  async submitLocalBuild(appId: string, version: string, artifact: string) {
    if (
      process.env.NODE_ENV === 'production' ||
      this.delivery !== 'local' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(new URL(this.origin).hostname)
    ) {
      fail('本地构建提交仅支持开发环境和本地产物服务；正式环境请使用应用发布工作流')
    }
    const deployed = this.platform.deployedRelease(appId)
    if (!deployed || deployed.runtime.type !== 'web' || deployed.manifest.version !== version) {
      return fail('构建版本与当前应用声明不一致，请重新构建后提交')
    }
    await this.platform.initialize()
    await this.artifacts.verify(appId, artifact)
    const existing = async () => {
      const rows = await this.source.getRepository(ApplicationReleaseEntity).find({
        select: { release_id: true, definition: true, revision: true, status: true },
        where: { app_id: appId },
      })
      const row = rows.find((row) => {
        const release = json<AppRelease>(row.definition)
        return !isDevelopmentRelease(release) && release.manifest.version === version
      })
      if (row) {
        const release = json<AppRelease>(row.definition)
        if (
          release.runtime.type !== 'web' ||
          release.runtime.integrity !== `sha256-${artifact}` ||
          release.runtime.entryUrl !== `${this.origin}/${appId}/${artifact}/`
        ) {
          throw ErrorCode.APP_VERSION_EXISTS(`v${version} 已绑定其他构建；请提高应用版本号后重新提交，不能覆盖原产物`)
        }
      }
      return row
    }
    // The fixed system actor denotes a local repository operator, not an administrator session.
    const actor = '00000000-0000-0000-0000-000000000000'
    let row = await existing()
    if (!row) {
      try {
        await this.save({
          appId,
          kind: this.platform.applicationKind(appId) || deployed.kind,
          version,
          name: deployed.manifest.name,
          description: deployed.manifest.description,
          icon: deployed.manifest.icon,
          iconAsset: deployed.manifest.iconAsset,
          iconVariant: deployed.manifest.iconVariant,
          color: deployed.manifest.color,
          runtime: 'web',
          artifact,
          releaseNotes: '',
          updatePrompt: deployed.updatePrompt,
        }, actor)
      } catch (error) {
        if (!(error && typeof error === 'object' && 'code' in error && error.code === 'APP_VERSION_EXISTS')) {
          throw error
        }
        // A second local submission may have committed the same version meanwhile.
      }
      row = await existing()
    }
    if (!row) {
      return fail('本地构建提交失败，请重新执行相同命令')
    }
    if (row.status === 'draft') {
      try {
        await this.transition(row.release_id, {
          action: 'submit',
          revision: Number(row.revision),
          expectedCurrentReleaseId: null,
        }, actor)
      } catch (error) {
        const latest = await existing()
        if (!latest || latest.status === 'draft') {
          throw error
        }
      }
      row = await existing()
    }
    if (!row) {
      return fail('本地构建记录已变化，请重新执行相同命令')
    }
    return { releaseId: row.release_id, revision: Number(row.revision), status: row.status }
  }

  /** Draft data never supplies executable server bindings. Existing capability contracts are copied from trusted deployment. */
  async save(
    input: unknown,
    actor: string,
    editingId?: string,
    build?: BuildImport,
  ) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      fail('版本内容无效')
    }
    const b = input as Record<string, unknown>
    if (
      Object.keys(b).some(
        (k) =>
          ![
            'appId',
            'kind',
            'version',
            'name',
            'description',
            'icon',
            'iconAsset',
            'iconVariant',
            'color',
            'releaseNotes',
            'updatePrompt',
            'artifact',
            'runtime',
            'revision',
          ].includes(k),
      )
    ) {
      fail('存在不支持的版本字段')
    }
    if (
      !validId(b.appId) ||
      !validVersion(b.version) ||
      !['system', 'user'].includes(String(b.kind)) ||
      !['shell', 'web'].includes(String(b.runtime))
    ) {
      fail('应用标识、类型或版本无效；版本格式为 1.0.0')
    }
    const appId = b.appId as string
    const name = text(b.name, '应用名称', 80)
    const description = text(b.description, '应用说明', 400)
    if (
      b.iconAsset !== undefined &&
      b.iconAsset !== '' &&
      !validApplicationIcon(b.iconAsset)
    ) {
      fail('图标需为 PNG、JPEG、WebP、GIF 或静态 SVG，最大 128 KB')
    }
    if (
      b.iconVariant !== undefined &&
      !['image', 'calendar', 'clock'].includes(String(b.iconVariant))
    ) {
      fail('图标显示方式无效')
    }
    const icon = text(b.icon || 'apps', '图标', 40)
    const color = text(b.color || 'blue', '图标颜色', 30)
    if (
      !/^[\w-]+$/.test(icon) ||
      !publicationColors.includes(color)
    ) {
      fail('图标或颜色无效')
    }
    const notes =
      typeof b.releaseNotes === 'string' && b.releaseNotes.length <= 4000
        ? b.releaseNotes.trim()
        : fail('更新说明最多 4000 个字符')
    if (b.updatePrompt !== undefined) {
      try {
        validateUpdatePrompt(b.updatePrompt)
      } catch {
        fail('更新提示配置无效')
      }
    }
    if (b.runtime === 'web') {
      await this.artifacts.verify(appId, String(b.artifact || ''))
    }
    return this.source.transaction(async (db) => {
      // Match seeding's exclusive registry lock; avoid a shared-to-exclusive upgrade.
      await db
        .createQueryBuilder()
        .insert()
        .into('application_registry')
        .values({
          app_id: () => ':p0',
          kind: () => ':p1',
          created_at: () => 'UTC_TIMESTAMP(3)',
        })
        .updateEntity(false)
        .setParameters({ p0: appId, p1: b.kind })
        .orUpdate(['app_id'])
        .execute()
      const application = await db
        .getRepository(ApplicationRegistryEntity)
        .findOne({
          select: { kind: true },
          where: { app_id: appId },
          lock: { mode: 'pessimistic_write' },
        })
      if (!application) {
        throw ErrorCode.APP_NOT_FOUND()
      }
      if (application.kind !== b.kind) {
        fail('应用类型已固定，不能通过更新版本改变系统应用的卸载规则')
      }
      const imports = db.getRepository(ApplicationBuildImportEntity)
      const previous = build && await imports.findOneBy({ app_id: appId, version: String(b.version) })
      const all = await db.getRepository(ApplicationReleaseEntity).find({
        select: {
          release_id: true,
          app_id: true,
          definition: true,
          definition_hash: true,
          published: true,
          created_at: true,
          status: true,
          revision: true,
          release_notes: true,
          submitted_by: true,
          submitted_at: true,
          published_by: true,
          published_at: true,
        },
        where: { app_id: appId },
        order: { published: 'DESC', created_at: 'DESC' },
      })
      const imported = previous && all.find((row) => row.release_id === previous.release_id)
      if (previous && build) {
        const provenance = json<BuildImport['source']>(previous.source)
        const newerRun = provenance.repository === build.source.repository && BigInt(build.source.runId) > BigInt(provenance.runId)
        if (imported && previous.bundle_sha256 === build.sha256) {
          if (newerRun && imported.status === 'submitted') {
            await imports.update({ release_id: imported.release_id }, { source: build.source, credential_id: build.credentialId })
          }
          return { releaseId: imported.release_id, revision: imported.revision, status: imported.status }
        }
        if (!imported || imported.status !== 'submitted' || imported.published || imported.published_at) {
          throw ErrorCode.APP_BUILD_CONFLICT('该版本已发布或结束审核，请提高版本号')
        }
        if (!newerRun) {
          throw ErrorCode.APP_BUILD_CONFLICT('不同构建只能由同仓库的新工作流替换待发布候选，请发起新运行')
        }
      }
      const old = editingId ? all.find((r) => r.release_id === editingId) : null
      if (editingId && !old) {
        throw ErrorCode.APP_RELEASE_NOT_FOUND()
      }
      if (
        old &&
        (old.status !== 'draft' || Number(old.revision) !== b.revision)
      ) {
        throw ErrorCode.APP_DRAFT_CHANGED()
      }
      for (const row of all) {
        const definition = json<AppRelease>(row.definition)
        if (row.release_id === editingId || definition.manifest.version !== b.version || isDevelopmentRelease(definition)) {
          continue
        }
        if (!build || (row !== imported && !untouchedSeed(row, definition))) {
          throw ErrorCode.APP_VERSION_EXISTS()
        }
        // Retire the unpublished receipt atomically with its replacement. A stale
        // approval holds the old ID and cannot publish the new bytes by accident.
        const removed = await db.getRepository(ApplicationReleaseEntity).delete({
          release_id: row.release_id,
          status: 'submitted',
          published: 0,
          revision: row.revision,
        })
        if (removed.affected !== 1) {
          throw ErrorCode.APP_RELEASE_CHANGED()
        }
        await this.audit(db, appId, row.release_id, 'supersede_candidate', actor, { version: String(b.version), source: build.source })
      }
      if (previous) {
        await imports.delete({ release_id: previous.release_id })
      }
      // New capabilities come only from trusted deployed code. In particular a
      // new build must not inherit an older published version's permission list.
      const deployed = this.platform.deployedRelease(appId)
      const base = deployed?.manifest.version === b.version
        ? deployed
        : all[0] ? json<AppRelease>(all[0].definition) : undefined
      if (
        b.runtime === 'shell' &&
        (!this.platform.deployedRelease(appId) ||
          base?.runtime.type !== 'shell')
      ) {
        fail('只有已经部署的宿主应用才能选择内置页面')
      }
      if (base?.runtime.type === 'shell' && b.runtime !== 'shell') {
        fail('此应用的资源与交互协议尚未迁移，暂不能切换为独立 Web 页面')
      }
      const releaseId = editingId || `${appId.slice(0, 32)}-${randomUUID()}`
      const release: AppRelease = {
        appId,
        releaseId,
        protocol: 1,
        kind: application.kind,
        manifest: {
          id: appId,
          name,
          description,
          icon,
          ...(b.iconAsset ? { iconAsset: b.iconAsset as string } : {}),
          ...(b.iconVariant
            ? { iconVariant: b.iconVariant as 'image' | 'calendar' | 'clock' }
            : {}),
          color,
          version: b.version as string,
          skillIds: base?.manifest.skillIds || [],
          ...(base?.manifest.quickActions && { quickActions: base.manifest.quickActions }),
          ...(base?.manifest.quickInput && { quickInput: base.manifest.quickInput }),
        },
        platforms: base?.platforms || ['web', 'android', 'ios'],
        runtime:
          b.runtime === 'shell'
            ? { type: 'shell' }
            : {
                type: 'web',
                entryUrl: `${this.origin}/${appId}/${b.artifact}/`,
                integrity: `sha256-${b.artifact}`,
              },
        backend: base?.backend || { type: 'none', binding: '' },
        permissions: base?.permissions || [],
        clientTools: base?.clientTools || [],
        ...(base?.receivers && { receivers: base.receivers }),
        ...(base?.receiveFileTypes && { receiveFileTypes: base.receiveFileTypes }),
        updatePrompt: (b.updatePrompt ??
          base?.updatePrompt) as AppRelease['updatePrompt'],
        defaultInstalled: base?.defaultInstalled ?? false,
        guestAccess: base?.guestAccess ?? this.platform.deployedRelease(appId)?.guestAccess,
      }
      const preserveMetadata = imported && imported.revision > 1
      const initialRevision = preserveMetadata ? imported.revision : 1
      if (preserveMetadata) {
        release.updatePrompt = json<AppRelease>(imported.definition).updatePrompt
      }
      validateRelease(release)
      if (build) {
        const readiness = await this.readiness(release)
        if (!readiness.ready) {
          fail(readiness.reason)
        }
      }
      if (old) {
        await db.getRepository(ApplicationReleaseEntity).update(
          { release_id: releaseId },
          {
            definition: release,
            definition_hash: hash(release),
            release_notes: notes,
            revision: () => 'revision+1',
          },
        )
      } else {
        await db.getRepository(ApplicationReleaseEntity).insert({
          release_id: releaseId,
          app_id: appId,
          definition: release,
          definition_hash: hash(release),
          published: 0,
          status: 'draft',
          release_notes: preserveMetadata ? imported.release_notes : notes,
          revision: initialRevision,
          created_at: () => 'UTC_TIMESTAMP(3)',
        })
      }
      await this.audit(
        db,
        appId,
        releaseId,
        old ? 'edit_draft' : 'create_draft',
        actor,
        { version: String(b.version), definitionHash: hash(release) },
      )
      if (build) {
        await db.getRepository(ApplicationBuildImportEntity).insert({
          app_id: appId,
          version: String(b.version),
          release_id: releaseId,
          bundle_sha256: build.sha256,
          object_url: build.objectUrl,
          source: build.source,
          credential_id: build.credentialId,
        })
        await db.getRepository(ApplicationReleaseEntity).update(
          { release_id: releaseId },
          {
            status: 'submitted',
            submitted_by: actor,
            submitted_at: () => 'UTC_TIMESTAMP(3)',
          },
        )
        await this.audit(db, appId, releaseId, 'submit', actor, {
          ...build,
          origin: 'github_actions',
        })
      }
      return {
        releaseId,
        revision: old ? Number(old.revision) + 1 : initialRevision,
        status: build ? 'submitted' : 'draft',
      }
    })
  }

  /** Submitted builds remain immutable; administrators may prepare their update copy before publication. */
  async updateMetadata(id: string, input: unknown, actor: string) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      fail('更新信息无效')
    }
    const b = input as Record<string, unknown>
    if (
      Object.keys(b).some(
        (key) => !['revision', 'releaseNotes', 'updatePrompt'].includes(key),
      ) ||
      !Number.isSafeInteger(b.revision) ||
      Number(b.revision) < 1 ||
      typeof b.releaseNotes !== 'string' ||
      b.releaseNotes.length > 4000
    ) {
      fail('仅支持修改更新说明和提示；更新说明最多 4000 个字符')
    }
    if (b.updatePrompt !== undefined) {
      try {
        validateUpdatePrompt(b.updatePrompt)
      } catch {
        fail('更新提示配置无效')
      }
    }
    const notes = (b.releaseNotes as string).trim()
    return this.source.transaction(async (db) => {
      const ref = await db
        .getRepository(ApplicationReleaseEntity)
        .findOne({ select: { app_id: true }, where: { release_id: id } })
      if (!ref) {
        throw ErrorCode.APP_RELEASE_NOT_FOUND()
      }
      // Serialize with publication and build import using the same registry lock order.
      await db.getRepository(ApplicationRegistryEntity).find({
        select: { app_id: true },
        where: { app_id: ref.app_id },
        lock: { mode: 'pessimistic_write' },
      })
      const row = await db.getRepository(ApplicationReleaseEntity).findOne({
        select: {
          release_id: true,
          app_id: true,
          definition: true,
          definition_hash: true,
          published: true,
          created_at: true,
          status: true,
          revision: true,
          release_notes: true,
          submitted_by: true,
          submitted_at: true,
          published_by: true,
          published_at: true,
        },
        where: { release_id: id },
        lock: { mode: 'pessimistic_write' },
      })
      if (!row) {
        throw ErrorCode.APP_RELEASE_NOT_FOUND()
      }
      if (Number(row.revision) !== b.revision) {
        throw ErrorCode.APP_RELEASE_CHANGED()
      }
      if (row.status !== 'submitted') {
        throw ErrorCode.APP_RELEASE_LOCKED()
      }
      const release = json<AppRelease>(row.definition)
      if (b.updatePrompt !== undefined) {
        release.updatePrompt = b.updatePrompt as AppRelease['updatePrompt']
      }
      validateRelease(release)
      await db.getRepository(ApplicationReleaseEntity).update(
        { release_id: id },
        {
          definition: release,
          definition_hash: hash(release),
          release_notes: notes,
          revision: () => 'revision+1',
        },
      )
      await this.audit(db, ref.app_id, id, 'edit_metadata', actor, {
        version: release.manifest.version,
        definitionHash: hash(release),
      })
      return {
        releaseId: id,
        revision: Number(row.revision) + 1,
        status: 'submitted',
      }
    })
  }

  async transition(id: string, input: unknown, actor: string) {
    const b = input as {
      action?: string
      revision?: number
      expectedCurrentReleaseId?: string | null
    }
    if (
      !b ||
      Object.keys(b).some(
        (k) => !['action', 'revision', 'expectedCurrentReleaseId'].includes(k),
      ) ||
      !['submit', 'publish'].includes(b.action || '') ||
      !Number.isSafeInteger(b.revision) ||
      !Object.hasOwn(b, 'expectedCurrentReleaseId') ||
      (b.expectedCurrentReleaseId !== null &&
        typeof b.expectedCurrentReleaseId !== 'string')
    ) {
      fail('发布操作参数无效')
    }
    const result = await this.source.transaction(async (db) => {
      const ref = await db
        .getRepository(ApplicationReleaseEntity)
        .findOne({ select: { app_id: true }, where: { release_id: id } })
      if (!ref) {
        throw ErrorCode.APP_RELEASE_NOT_FOUND()
      }
      await db.getRepository(ApplicationRegistryEntity).find({
        select: { app_id: true },
        where: { app_id: ref.app_id },
        lock: { mode: 'pessimistic_write' },
      })
      const row = await db.getRepository(ApplicationReleaseEntity).findOne({
        select: {
          release_id: true,
          app_id: true,
          definition: true,
          definition_hash: true,
          published: true,
          created_at: true,
          status: true,
          revision: true,
          release_notes: true,
          submitted_by: true,
          submitted_at: true,
          published_by: true,
          published_at: true,
        },
        where: { release_id: id },
        lock: { mode: 'pessimistic_write' },
      })
      if (!row) {
        throw ErrorCode.APP_RELEASE_NOT_FOUND()
      }
      if (Number(row.revision) !== b.revision) {
        throw ErrorCode.APP_RELEASE_CHANGED()
      }
      const release = json<AppRelease>(row.definition)
      if (b.action === 'submit') {
        if (row.status !== 'draft') {
          throw ErrorCode.APP_RELEASE_LOCKED('只有草稿可以提交')
        }
        const readiness = await this.readiness(release)
        if (!readiness.ready) {
          fail(readiness.reason)
        }
        await db.getRepository(ApplicationReleaseEntity).update(
          { release_id: id },
          {
            status: 'submitted',
            submitted_by: actor,
            submitted_at: () => 'UTC_TIMESTAMP(3)',
            revision: () => 'revision+1',
          },
        )
      } else {
        if (!['submitted', 'retired'].includes(row.status)) {
          throw ErrorCode.APP_RELEASE_NOT_SUBMITTED()
        }
        const current = await db
          .getRepository(ApplicationReleaseEntity)
          .findOne({
            select: { release_id: true },
            where: { app_id: ref.app_id, published: 1 },
          })
        if ((current?.release_id || null) !== b.expectedCurrentReleaseId) {
          throw ErrorCode.APP_PUBLICATION_CHANGED()
        }
        const readiness = await this.readiness(release)
        if (!readiness.ready) {
          fail(readiness.reason)
        }
        await db
          .getRepository(ApplicationReleaseEntity)
          .update(
            { app_id: ref.app_id, published: 1 },
            { published: 0, status: 'retired', revision: () => 'revision+1' },
          )
        await db.getRepository(ApplicationReleaseEntity).update(
          { release_id: id },
          {
            published: 1,
            status: 'published',
            published_by: actor,
            published_at: () => 'UTC_TIMESTAMP(3)',
            revision: () => 'revision+1',
          },
        )
      }
      await this.audit(db, ref.app_id, id, b.action!, actor, {
        version: release.manifest.version,
        previous: b.expectedCurrentReleaseId,
      })
      return { releaseId: id }
    })
    if (b.action === 'publish') {
      this.platform.invalidateCatalog()
    }
    return result
  }
}
