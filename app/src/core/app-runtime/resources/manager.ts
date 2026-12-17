import type { DeviceResourceState, RuntimeDescriptor } from '@t-box/app-contracts'
import type { ApplicationPackage, JournalStorage, PackageInspection, ResourceAdapter, ResourceProgress } from './contracts'
import { ErrorCode } from '../../../error-codes'

export function applicationPackage(value: { appId: string, releaseId: string, entryUrl: string, integrity?: string }, requireLocalPackage = false): ApplicationPackage | undefined {
  const digest = value.integrity?.replace(/^sha256-/, '')
  if (!digest || /^0{64}$/.test(digest)) {
    if (requireLocalPackage) {
      throw ErrorCode.INTERNAL_INVALID_APPLICATION_PACKAGE('此应用版本缺少本地资源包摘要，请联系管理员重新发布子应用')
    }
    return
  }
  const url = new URL(value.entryUrl)
  if (!/^[a-z][\w-]{0,63}$/.test(value.appId) || !/^[a-f0-9]{64}$/.test(digest) || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || !url.pathname.endsWith(`/${value.appId}/${digest}/`)) {
    throw ErrorCode.INTERNAL_INVALID_APPLICATION_PACKAGE()
  }
  return { appId: value.appId, releaseId: value.releaseId, entryUrl: url.href, digest }
}

type Installation = Pick<RuntimeDescriptor, 'subject' | 'generation'>

function quarantineKey(pkg: ApplicationPackage, installation?: Installation) {
  return installation ? `${installation.subject}:${installation.generation}|${pkg.entryUrl}` : pkg.entryUrl
}

/** Public static resources are device scoped; healthy bindings are isolated by authenticated subject. */
export class ApplicationResourceManager {
  private preparing = new Map<string, Promise<'ready' | 'unsupported'>>()
  private listeners = new Map<string, Set<(value: ResourceProgress) => void>>()
  constructor(readonly adapter: ResourceAdapter, readonly storage: JournalStorage, readonly notify: (pkg: ApplicationPackage, state: DeviceResourceState) => void = () => {}) {}
  journal() {
    return this.storage.read() ?? { prepared: [], healthy: {}, quarantined: [] }
  }

  prepare(pkg: ApplicationPackage, progress?: (value: ResourceProgress) => void, repair = false) {
    const key = pkg.entryUrl
    let listeners = this.listeners.get(key)
    if (!listeners) {
      listeners = new Set()
      this.listeners.set(key, listeners)
    }
    if (progress) {
      listeners.add(progress)
    }
    const pending = this.preparing.get(key)
    if (pending) {
      return pending
    }
    this.notify(pkg, { status: 'preparing' })
    const task = this.adapter.prepare(pkg, (value) => {
      this.notify(pkg, { status: 'preparing', completed: value.completed, total: value.total })
      for (const listener of this.listeners.get(key) ?? []) {
        listener(value)
      }
    }, repair).then((state) => {
      this.notify(pkg, { status: state })
      if (state === 'ready') {
        const journal = this.journal()
        journal.prepared = [...journal.prepared.filter((p) => p.entryUrl !== key), pkg].slice(-64)
        this.storage.write(journal)
      }
      return state
    }).catch((error) => {
      this.notify(pkg, { status: 'failed' })
      throw error
    }).finally(() => {
      this.preparing.delete(key)
      this.listeners.delete(key)
    })
    this.preparing.set(key, task)
    return task
  }

  isQuarantined(pkg: ApplicationPackage, installation?: Installation) {
    const blocked = this.journal().quarantined
    // Old device-wide records have no installation identity. Do not let
    // them prevent a different account or a fresh install from starting.
    return blocked.includes(quarantineKey(pkg, installation))
  }

  async open(pkg: ApplicationPackage, progress?: (value: ResourceProgress) => void, installation?: Installation) {
    if (this.isQuarantined(pkg, installation)) {
      throw ErrorCode.INTERNAL_APPLICATION_VERSION_QUARANTINED()
    }
    if (this.adapter.localLaunch) {
      return this.adapter.open(pkg)
    }
    // Adapter always checks the real completion marker. Browser eviction cannot leave a false "installed" flag.
    const state = await this.prepare(pkg, progress)
    return this.adapter.open(pkg, state === 'ready' ? 'local' : 'network')
  }

  healthy(subject: string, pkg: ApplicationPackage, generation = 1) {
    const journal = this.journal()
    const key = this.healthKey(subject, pkg.appId, generation)
    const previous = journal.healthy[key]
    journal.healthy[key] = {
      current: pkg,
      previous: previous?.current.releaseId === pkg.releaseId ? previous.previous : previous?.current,
    }
    journal.healthy = Object.fromEntries(Object.entries(journal.healthy).slice(-128))
    journal.quarantined = journal.quarantined.filter((entry) => entry !== pkg.entryUrl)
    this.storage.write(journal)
    const previousDigest = journal.healthy[key]?.previous?.digest
    const update = journal.prepared.filter((p) => p.appId === pkg.appId && p.digest !== pkg.digest && p.digest !== previousDigest).at(-1)
    for (const old of this.disposable(pkg, update ? [update.digest] : [])) {
      void this.removeOld(old).catch(() => {})
    }
  }

  // Packages are shared across identities. Even another account's rollback
  // copy must survive cleanup, without exposing its binding to the caller.
  disposable(pkg: ApplicationPackage, protectedDigests: string[]) {
    const journal = this.journal()
    const keep = new Set([pkg.digest, ...protectedDigests])
    for (const { current, previous } of Object.values(journal.healthy)) {
      for (const item of [current, previous]) {
        if (item?.appId === pkg.appId) {
          keep.add(item.digest)
        }
      }
    }
    return journal.prepared.filter((item) => item.appId === pkg.appId && !keep.has(item.digest) && !this.preparing.has(item.entryUrl))
  }

  private async removeOld(old: ApplicationPackage) {
    await this.adapter.remove(old)
    const journal = this.journal()
    journal.prepared = journal.prepared.filter((item) => item.entryUrl !== old.entryUrl)
    this.storage.write(journal)
  }

  async inspect(pkg: ApplicationPackage): Promise<PackageInspection> {
    await this.preparing.get(pkg.entryUrl)?.catch(() => {})
    return this.adapter.inspect?.(pkg) ?? { state: 'unsupported' }
  }

  async clean(pkg: ApplicationPackage, protect: () => string[], current: () => boolean) {
    if (!current() || !this.adapter.inspect) {
      return
    }
    const checked = await this.adapter.inspect(pkg, true)
    if (checked.state !== 'ready') {
      throw ErrorCode.INTERNAL_APPLICATION_RESOURCES_FAILED('请先修复当前资源包')
    }
    for (const old of this.disposable(pkg, protect())) {
      if (current() && this.disposable(pkg, protect()).some((item) => item.entryUrl === old.entryUrl)) {
        await this.removeOld(old)
      }
    }
  }

  private healthKey(subject: string, appId: string, generation: number) {
    return `${subject}:${appId}:${generation}`
  }

  fallback(subject: string, appId: string, failedReleaseId: string, generation = 1) {
    const healthy = this.journal().healthy[this.healthKey(subject, appId, generation)]
    const candidate = healthy?.current.releaseId === failedReleaseId ? healthy.previous : healthy?.current
    return candidate?.appId === appId && candidate.releaseId !== failedReleaseId ? candidate : undefined
  }

  quarantine(pkg: ApplicationPackage, installation?: Installation) {
    this.notify(pkg, { status: 'failed' })
    const journal = this.journal()
    journal.quarantined = [...new Set([...journal.quarantined, quarantineKey(pkg, installation)])].slice(-128)
    this.storage.write(journal)
  }

  async repair(pkg: ApplicationPackage, installation?: Installation) {
    // Never evict the last usable package before a replacement is verified.
    await this.preparing.get(pkg.entryUrl)?.catch(() => {})
    const state = await this.prepare(pkg, undefined, true)
    if (state !== 'ready') {
      throw ErrorCode.INTERNAL_APPLICATION_RESOURCES_FAILED('当前应用包不支持修复，请更新应用后重试')
    }
    const journal = this.journal()
    journal.quarantined = journal.quarantined.filter((entry) => entry !== pkg.entryUrl && entry !== quarantineKey(pkg, installation))
    this.storage.write(journal)
    return state
  }
}
