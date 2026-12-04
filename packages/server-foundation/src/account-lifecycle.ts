import type { EntityManager } from 'typeorm'

/** Trusted in-process hook. Use this transaction only; no network calls or independent commits. */
export interface AccountLifecycleContext {
  db: EntityManager
  userId: string
  subject: string
}
export interface ApplicationAccountLifecycle {
  appId: string
  /** Explicitly declare no effect instead of silently omitting lifecycle support. */
  deactivated: ((context: AccountLifecycleContext) => Promise<void>) | 'none'
  registered?: (context: AccountLifecycleContext) => Promise<void>
}
