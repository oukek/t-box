import type { DatabaseDocument, DatabaseWrite, SyncStatus } from '@t-box/app-sdk'
import type { Snapshot } from './engine'
import type { Outbox, Page, Receipt, RemoteRow } from './outbox'
import { SdkErrorCode } from '@t-box/app-sdk'
import { shallowReactive } from 'vue'
import { request } from '../../network'
import { execute, identifier, measure } from './engine'
import { acknowledge, merge, nextMutation, register, resolveConflict } from './outbox'
import { accessDatabase } from './store'

interface Binding {
  userId: string
  appId: string
  generation: number
  releaseId: string
  subject: string
  allowed: () => boolean
}
interface Rule { name: string, version: number, collection: string }
interface Change<T> { result: T, remote?: RemoteRow[] }

function applyRemote(db: Snapshot, rule: Rule, rows: RemoteRow[]) {
  const writes: DatabaseWrite[] = rows.map(({ document, id }) => {
    if (document === null) {
      return { collection: rule.collection, action: 'remove', id }
    }
    if (document.id !== id) {
      throw SdkErrorCode.INVALID_ARGUMENTS()
    }
    return { collection: rule.collection, action: 'put', document }
  })
  // Remote changes go through the same validation and indexing, without echo.
  return execute(db, { ...rule, op: 'write', input: { writes } }).change
}

function status(queue: Outbox, phase: SyncStatus['phase']): SyncStatus {
  const conflicts = queue.pending.flatMap((job) => job.conflict ? [{ key: job.key, id: job.id, version: job.conflict.version }] : [])
  return { pending: queue.pending.length, conflicts, phase }
}

export const syncJobs = shallowReactive(new Map<string, SyncJob>())

class SyncJob {
  readonly lifetime = new AbortController()
  readonly owners = shallowReactive(new Set<Binding>())
  readonly state = shallowReactive<SyncStatus>({ phase: 'idle', pending: 0, conflicts: [] })
  private timer?: ReturnType<typeof setTimeout>
  private running = false
  private again = false
  private failures = 0

  constructor(readonly binding: Binding, readonly rule: Rule) {
    window.addEventListener('online', this.wake, { signal: this.lifetime.signal })
    window.addEventListener('offline', this.wake, { signal: this.lifetime.signal })
    window.addEventListener('focus', this.wake, { signal: this.lifetime.signal })
  }

  get active() {
    return !this.lifetime.signal.aborted && [...this.owners].some((owner) => owner.allowed())
  }

  private authorize = () => {
    this.lifetime.signal.throwIfAborted()
    if (!this.active) {
      throw SdkErrorCode.CAPABILITY_UNAVAILABLE()
    }
  }

  private access<T>(write: boolean, fn: (queue: Outbox, db: Snapshot) => Change<T>, policy?: unknown) {
    const { appId, userId, generation } = this.binding
    const { name, version, collection } = this.rule
    return accessDatabase(appId, userId, name, write, this.lifetime.signal, this.authorize, (db) => {
      if (db.version !== version) {
        throw SdkErrorCode.DATABASE_VERSION()
      }
      const queue = policy === undefined ? db.sync?.get(collection) : register(db, collection, generation, policy)
      if (!queue || queue.generation !== generation) {
        throw SdkErrorCode.CAPABILITY_UNAVAILABLE()
      }
      const { result, remote } = fn(queue, db)
      const change = remote?.length ? applyRemote(db, this.rule, remote) : undefined
      if (write && !change) {
        measure(db)
      }
      return { result, dirty: write, change }
    })
  }

  async start(policy: unknown) {
    const snapshot = await this.access(true, (queue) => ({ result: status(queue, this.state.phase) }), policy)
    Object.assign(this.state, snapshot)
    this.wake()
    return snapshot
  }

  async inspect() {
    const snapshot = await this.access(false, (queue) => ({ result: status(queue, this.state.phase) }))
    Object.assign(this.state, snapshot)
    return snapshot
  }

  async resolve(key: string, choice: unknown) {
    await this.access(true, (queue) => {
      const row = resolveConflict(queue, key, choice)
      return { result: null, remote: row ? [row] : [] }
    })
    this.wake()
  }

  conflict(key: string) {
    return this.access(false, (queue, db) => {
      const job = queue.pending.find((item) => item.key === key && item.conflict)
      if (!job) {
        throw SdkErrorCode.DATABASE_CONFLICT()
      }
      const local: DatabaseDocument | null = db.tables.get(this.rule.collection)?.rows.get(job.id) ?? null
      return { result: { local, remote: job.conflict!.document } }
    })
  }

  private async send<T>(data: object, key?: string) {
    this.authorize()
    const { appId, generation, releaseId, subject } = this.binding
    const response = await request<{ data: T }>(`/applications/${encodeURIComponent(appId)}/sync`, {
      method: 'POST',
      signal: this.lifetime.signal,
      redirect: 'error',
      canShowQuota: () => false,
      headers: key ? { 'Idempotency-Key': key } : {},
      body: JSON.stringify({ generation, releaseId, subject, database: this.rule.name, collection: this.rule.collection, ...data }),
    })
    this.authorize()
    return response.data
  }

  private async flush() {
    for (;;) {
      const next = await this.access(false, (queue) => ({ result: nextMutation(queue) }))
      if (!next) {
        break
      }
      const receipt = await this.send<Receipt>({ mutation: next.mutation }, next.key)
      await this.access(true, (queue) => {
        const row = acknowledge(queue, next.key, receipt)
        return { result: null, remote: row ? [row] : [] }
      })
    }
    for (;;) {
      const after = await this.access(false, (queue) => ({ result: queue.cursor }))
      const page = await this.send<Page>({ after })
      if (page.changes.length) {
        await this.access(true, (queue) => ({ result: null, remote: queue.cursor === after ? merge(queue, page) : [] }))
      }
      if (!page.more || !page.changes.length) {
        return
      }
    }
  }

  wake = () => {
    if (this.lifetime.signal.aborted) {
      return
    }
    clearTimeout(this.timer)
    if (this.running) {
      this.again = true
      return
    }
    this.timer = setTimeout(() => void this.run(), 30)
  }

  private async run() {
    this.running = true
    try {
      await this.inspect()
      if (!navigator.onLine) {
        this.state.phase = 'offline'
        return
      }
      this.state.phase = 'syncing'
      await this.flush()
      await this.inspect()
      this.failures = 0
      this.state.phase = this.state.conflicts.length ? 'conflict' : 'idle'
    } catch (error) {
      if (this.lifetime.signal.aborted) {
        return
      }
      const code = (error as { status?: number }).status
      this.state.phase = navigator.onLine ? 'failed' : 'offline'
      if (navigator.onLine && (!code || code >= 500 || code === 429) && this.failures < 6) {
        this.timer = setTimeout(this.wake, 1000 * 2 ** this.failures++)
      }
    } finally {
      this.running = false
      if (this.again) {
        this.again = false
        this.wake()
      }
    }
  }

  dispose() {
    this.lifetime.abort()
    clearTimeout(this.timer)
  }
}

// Windows share a single drain. Removing a window releases only its own lease.
export function createSyncScope() {
  const leases = new Map<string, Binding>()
  function drop(key: string) {
    const job = syncJobs.get(key)
    const owner = leases.get(key)
    leases.delete(key)
    if (owner && job?.owners.delete(owner) && !job.owners.size) {
      job.dispose()
      syncJobs.delete(key)
    }
  }
  return {
    clear() {
      for (const key of leases.keys()) {
        drop(key)
      }
    },
    async request(binding: Binding, args: Record<string, unknown>) {
      const { name, collection, version, op } = args
      identifier(name)
      identifier(collection)
      if (typeof version !== 'number' || !Number.isSafeInteger(version) || !binding.allowed()) {
        throw SdkErrorCode.CAPABILITY_UNAVAILABLE()
      }
      const { userId, appId, generation, releaseId } = binding
      const key = JSON.stringify([userId, appId, generation, releaseId, name, version, collection])
      let job = syncJobs.get(key)
      if (op === 'register') {
        if (!job) {
          job = new SyncJob(binding, { name, version, collection })
          syncJobs.set(key, job)
        }
        const previous = leases.get(key)
        if (!previous) {
          leases.set(key, binding)
          job.owners.add(binding)
        }
        try {
          return await job.start(args.policy ?? 'manual')
        } catch (error) {
          if (!previous) {
            drop(key)
          }
          throw error
        }
      }
      if (!job || !leases.has(key)) {
        throw SdkErrorCode.CAPABILITY_UNAVAILABLE('请先注册集合的同步规则')
      }
      if (op === 'status') {
        return job.inspect()
      }
      if (op === 'retry') {
        return job.wake()
      }
      if (op === 'stop') {
        return drop(key)
      }
      if (op === 'resolve' && typeof args.key === 'string') {
        return job.resolve(args.key, args.choice)
      }
      if (op === 'conflict' && typeof args.key === 'string') {
        return job.conflict(args.key)
      }
      throw SdkErrorCode.INVALID_ARGUMENTS()
    },
  }
}

export function wakeSync(user: string, app: string, name: unknown) {
  for (const job of syncJobs.values()) {
    if (job.binding.userId === user && job.binding.appId === app && job.rule.name === name) {
      job.wake()
    }
  }
}
