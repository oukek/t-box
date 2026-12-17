import type { Actor } from '@t-box/app-server-sdk'
import type { IdentityService } from './service.js'
import { randomBytes } from 'node:crypto'
import { object } from '@t-box/server-foundation/input'
import { AppUserEntity, UserSessionEntity } from '@t-box/server-foundation/persistence/identity-entities'
import { LessThan } from 'typeorm'
import { digest } from '../admin/crypto.js'
import { ErrorCode } from '../error-codes.js'
import { AccountGuard, AccountPreference, CredentialAccount } from './account-entities.js'
import { releaseAppleGrant } from './apple-grants.js'
import { AccountDeactivation, assertAccountActive, DeactivationTicket } from './deactivation-entities.js'

export class AccountDeactivationService {
  constructor(private readonly identity: IdentityService) {}

  async prepare(actor: Actor) {
    return this.identity.source.transaction(async (db) => {
      const revision = await this.identity.accounts.lock(db)
      const current = await this.identity.authenticateHash(actor.sessionHash, db)
      const ticket = randomBytes(32).toString('hex')
      const expiresAt = new Date(Date.now() + 5 * 60_000)
      await db.getRepository(DeactivationTicket).delete({ expiresAt: LessThan(new Date()) })
      await db.getRepository(DeactivationTicket).insert({ hash: digest(ticket), userId: current.user.id, sessionHash: actor.sessionHash, revision, expiresAt })
      return { ticket, user: current.user, expiresAt: expiresAt.toISOString() }
    })
  }

  async confirm(value: unknown, actor: Actor) {
    const input = object(value, ['ticket', 'userId', 'confirmation'])
    if (typeof input.ticket !== 'string' || !/^[a-f0-9]{64}$/.test(input.ticket) || input.userId !== actor.user.id || input.confirmation !== '永久停用') {
      throw ErrorCode.INVALID_ARGUMENTS('请核对当前账号并输入“永久停用”')
    }
    return this.identity.source.transaction(async (db) => {
      const revision = await this.identity.accounts.lock(db)
      await this.identity.authenticateHash(actor.sessionHash, db)
      await assertAccountActive(db, actor.user.id, true)
      const proof = await db.getRepository(DeactivationTicket).findOneBy({ hash: digest(input.ticket as string) })
      if (!proof || proof.userId !== actor.user.id || proof.sessionHash !== actor.sessionHash || proof.revision !== revision || proof.expiresAt.getTime() <= Date.now()) {
        throw ErrorCode.INVALID_ARGUMENTS('确认已过期或账号关联已变化，请重新打开永久停用确认')
      }
      const userId = actor.user.id
      await db.getRepository(AccountDeactivation).insert({ userId, createdAt: new Date() })
      await db.getRepository(AppUserEntity).update({ id: userId }, { enabled: false, passwordHash: '!permanently-deactivated' })
      // Revoke authentication metadata only. Business rows and profile stay under the old ID.
      const apple = await db.getRepository(CredentialAccount).findOneBy({ userId, kind: 'apple' })
      await db.getRepository(CredentialAccount).delete({ userId })
      if (apple) {
        await releaseAppleGrant(db, apple.credentialId)
      }
      await db.getRepository(AccountPreference).delete({ userId })
      await db.createQueryBuilder().update('apple_grants').set({ revoke_pending: 1 }).where({ user_id: userId }).execute()
      for (const table of ['apple_identities', 'phone_identities', 'wechat_identities', 'password_login_accounts', 'user_recovery_codes', 'wechat_bindings']) {
        await db.createQueryBuilder().delete().from(table).where('user_id=:userId', { userId }).execute()
      }
      await db.createQueryBuilder().update('review_accounts').set({ enabled: false, revision: () => 'revision+1' }).where('user_id=:userId', { userId }).execute()
      await db.createQueryBuilder().update('login_handoffs').set({ consumed: true, sourceHash: null }).where('user_id=:userId', { userId }).execute()
      await db.createQueryBuilder().update('wechat_login_flows').set({ status: 'cancelled', sessionCipher: null, sessionHash: null }).where('user_id=:userId', { userId }).execute()
      await db.getRepository(UserSessionEntity).delete({ userId })
      await db.getRepository(DeactivationTicket).delete({ userId })
      await db.getRepository(AccountGuard).increment({ id: 1 }, 'revision', 1)

      // Block old app instances and background installation retries. No business rows are erased.
      await db.createQueryBuilder().update('application_installations').set({ status: 'revoked', generation: () => 'generation+1', grants: () => 'JSON_ARRAY()', operation_id: null }).where('user_id=:userId', { userId }).execute()
      await db.createQueryBuilder().update('application_lifecycle_operations').set({ status: 'failed', lease_token: null, lease_until: null, error: '账号已永久停用' }).where('user_id=:userId AND status IN (:...statuses)', { userId, statuses: ['queued', 'pending'] }).execute()
      if (!this.identity.onDeactivated) {
        throw ErrorCode.INTERNAL_ACCOUNT_LIFECYCLE_REQUIRED()
      }
      await this.identity.onDeactivated(db, userId)
      await db.createQueryBuilder().update('agent_tasks').set({ cancel_requested: true, recovery_ready: false, recovery_auth_hash: null, status: () => 'IF(status=\'running\',status,\'cancelled\')', active_key: () => 'IF(status=\'running\',active_key,NULL)' }).where('user_id=:userId AND status IN (:...statuses)', { userId, statuses: ['queued', 'running', 'paused', 'waiting_client', 'needs_review'] }).execute()
      await db.createQueryBuilder().update('ai_memory_states').set({ enabled: false, autoExtract: false, epoch: () => 'epoch+1' }).where('user_id=:userId', { userId }).execute()
      return { deactivated: true as const }
    })
  }
}
