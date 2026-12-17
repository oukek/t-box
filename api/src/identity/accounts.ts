import type { Actor } from '@t-box/app-server-sdk'
import type { AccountChoice, AppUser, PhoneLoginResult } from '@t-box/shared'
import type { EntityManager } from 'typeorm'
import type { LoginCredentialRow } from './account-entities.js'
import type { IdentityService } from './service.js'
import { randomBytes } from 'node:crypto'
import { object } from '@t-box/server-foundation/input'
import { AppUserEntity, UserSessionEntity } from '@t-box/server-foundation/persistence/identity-entities'
import { isoTime } from '@t-box/server-foundation/time'
import { In, LessThan, Not } from 'typeorm'
import { digest } from '../admin/crypto.js'
import { ErrorCode } from '../error-codes.js'
import { AccountGuard, AccountPreference, AccountTicket, CredentialAccount, LoginCredential } from './account-entities.js'
import { releaseAppleGrant, retainAppleGrant } from './apple-grants.js'
import { assertAccountActive } from './deactivation-entities.js'
import { UserProfileEntity } from './profile-entity.js'
import { forbidReviewAssociation } from './review-accounts.js'

export const credentialId = (kind: string, scope: string, hash: string) => digest(`${kind}:${scope}:${hash}`)
export const bindingVersion = (links: { credentialId: string }[]) => digest(links.map((link) => link.credentialId).sort().join(':'))
export class AccountAccessService {
  constructor(private readonly identity: IdentityService) {}
  async lock(db: EntityManager) {
    const guard = await db.getRepository(AccountGuard).findOneOrFail({ where: { id: 1 }, lock: { mode: 'pessimistic_write' } })
    return guard.revision
  }

  async user(db: EntityManager, id: string): Promise<AppUser> {
    const user = await assertAccountActive(db, id)
    const profile = await db.getRepository(UserProfileEntity).findOneBy({ userId: id })
    return { id, username: user.username, nickname: user.nickname, createdAt: isoTime(user.createdAt), avatarUrl: profile?.avatarUrl || '' }
  }

  async credential(db: EntityManager, value: Omit<LoginCredentialRow, 'id'>) {
    const id = credentialId(value.kind, value.scope, value.identifierHash)
    await db.getRepository(LoginCredential).createQueryBuilder().insert().values({ ...value, id }).orIgnore().execute()
    return db.getRepository(LoginCredential).findOneByOrFail({ id })
  }

  async attach(db: EntityManager, credential: LoginCredentialRow, userId: string) {
    await assertAccountActive(db, userId, true)
    await db.getRepository(CredentialAccount).insert({ credentialId: credential.id, userId, kind: credential.kind, scope: credential.scope })
  }

  async choice(db: EntityManager, id: string): Promise<AccountChoice> {
    const links = await db.getRepository(CredentialAccount).findBy({ credentialId: id })
    const users = links.length ? await db.getRepository(AppUserEntity).find({ where: { id: In(links.map((l) => l.userId)), enabled: true }, order: { createdAt: 'ASC', id: 'ASC' } }) : []
    const accounts = await Promise.all(users.map((u) => this.user(db, u.id)))
    const preference = await db.getRepository(AccountPreference).findOneBy({ credentialId: id })
    return { accounts, selectedUserId: accounts.find((u) => u.id === preference?.userId)?.id ?? accounts[0]?.id ?? '' }
  }

  async select(db: EntityManager, id: string, userId: unknown) {
    if (typeof userId !== 'string' || !await db.getRepository(CredentialAccount).existsBy({ credentialId: id, userId })) {
      throw ErrorCode.ACCOUNT_CHOICE_INVALID()
    }
    const user = await this.user(db, userId)
    const linked = await db.getRepository(CredentialAccount).findBy({ userId })
    for (const link of linked) {
      await db.getRepository(AccountPreference).upsert({ credentialId: link.credentialId, userId }, ['credentialId'])
    }
    return user
  }

  async login(db: EntityManager, id: string, device: string): Promise<PhoneLoginResult> {
    const choice = await this.choice(db, id)
    if (!choice.accounts.length) {
      throw ErrorCode.UNAUTHENTICATED()
    }
    if (choice.accounts.length === 1) {
      return this.identity.session(db, choice.accounts[0]!, device)
    }
    const ticket = await this.ticket(db, id, device)
    return { selection: { ...choice, ticket } }
  }

  private async ticket(db: EntityManager, id: string, device: string, actorHash: string | null = null) {
    const token = randomBytes(32).toString('hex')
    const revision = await this.lock(db)
    await db.getRepository(AccountTicket).delete({ expiresAt: LessThan(new Date()) })
    await db.getRepository(AccountTicket).insert({ tokenHash: digest(token), credentialId: id, device, actorHash, revision, expiresAt: new Date(Date.now() + 5 * 60_000) })
    return token
  }

  /** Only fill missing complementary bindings; never replace another account's existing credentials. */
  async preview(db: EntityManager, id: string, actor: Actor) {
    const credential = await db.getRepository(LoginCredential).findOneByOrFail({ id })
    const choice = await this.choice(db, id)
    await forbidReviewAssociation(db, [actor.user.id, ...choice.accounts.map((u) => u.id)])
    const current = await this.user(db, actor.user.id)
    const accounts = [current, ...choice.accounts.filter((u) => u.id !== current.id)]
    const own = await db.getRepository(CredentialAccount).findBy({ userId: current.id })
    const previous = own.find((l) => l.kind === credential.kind && l.scope === credential.scope)
    const additions: { credential: LoginCredentialRow, userId: string }[] = []
    if (credential.kind === 'apple') {
      const action = previous?.credentialId === id ? '当前账号已绑定此 Apple 账号' : previous ? '将当前账号更换为刚授权的 Apple 账号' : '将刚授权的 Apple 账号绑定到当前账号'
      return { accounts, selectedUserId: current.id, changes: [action + '。仅共享 Apple 登录入口，不会同步其他登录方式。'], additions, credential, previous }
    }
    const changes = [`${previous && previous.credentialId !== id ? '更换' : '绑定'}当前账号的${credential.kind === 'phone' ? `手机号（${credential.label}）` : '微信'}；其他账号保留原绑定。`]
    for (const account of choice.accounts.filter((u) => u.id !== current.id)) {
      const other = await db.getRepository(CredentialAccount).findBy({ userId: account.id })
      for (const from of own.filter((l) => l.kind !== 'apple' && l.kind !== credential.kind)) {
        if (!other.some((l) => l.kind === from.kind && l.scope === from.scope)) {
          const complementary = await db.getRepository(LoginCredential).findOneByOrFail({ id: from.credentialId })
          additions.push({ credential: complementary, userId: account.id })
          changes.push(`账号「${account.nickname}」也将允许使用当前账号的${complementary.kind === 'phone' ? `手机号（${complementary.label}）` : '微信'}登录。`)
        }
      }
    }
    const otherLinks = choice.accounts.length ? await db.getRepository(CredentialAccount).findBy({ userId: In(choice.accounts.map((u) => u.id)) }) : []
    const complementary = otherLinks.filter((l) => l.kind !== 'apple' && l.kind !== credential.kind && !own.some((o) => o.kind === l.kind && o.scope === l.scope))
    for (const link of complementary) {
      if (complementary.some((other) => other.kind === link.kind && other.scope === link.scope && other.credentialId !== link.credentialId)) {
        continue
      }
      if (additions.some((a) => a.userId === current.id && a.credential.id === link.credentialId)) {
        continue
      }
      const shared = await db.getRepository(LoginCredential).findOneByOrFail({ id: link.credentialId })
      additions.push({ credential: shared, userId: current.id })
      changes.push(`当前账号也将允许使用对方账号的${shared.kind === 'phone' ? `手机号（${shared.label}）` : '微信'}登录。`)
    }
    // Sharing a complementary credential can also expose its already-associated accounts.
    // Include every such account in the confirmation, never hide indirect effects.
    for (const addition of additions) {
      const affected = await this.choice(db, addition.credential.id)
      for (const user of affected.accounts) {
        if (!accounts.some((account) => account.id === user.id)) {
          accounts.push(user)
        }
      }
    }
    return { accounts, selectedUserId: current.id, changes, additions, credential, previous }
  }

  async binding(db: EntityManager, id: string, actor: Actor) {
    const { accounts, selectedUserId, changes } = await this.preview(db, id, actor)
    return { binding: { accounts, selectedUserId, changes, ticket: await this.ticket(db, id, '', actor.sessionHash) } }
  }

  async bind(db: EntityManager, id: string, actor: Actor) {
    await this.identity.authenticateHash(actor.sessionHash, db)
    const preview = await this.preview(db, id, actor)
    if (preview.previous?.credentialId !== id) {
      if (preview.previous) {
        const old = { credentialId: preview.previous.credentialId, userId: actor.user.id }
        await db.getRepository(CredentialAccount).delete(old)
        await db.getRepository(AccountPreference).delete(old)
        if (preview.previous.kind === 'apple') {
          await releaseAppleGrant(db, old.credentialId)
        }
      }
      await this.attach(db, preview.credential, actor.user.id)
    }
    if (preview.credential.kind === 'apple') {
      await retainAppleGrant(db, id)
    }
    for (const addition of preview.additions) {
      await this.attach(db, addition.credential, addition.userId)
    }
    // Rebinding invalidates old device sessions for the changed account; the initiating session remains.
    if (preview.previous && preview.previous.credentialId !== id) {
      await db.getRepository(UserSessionEntity).delete({ userId: actor.user.id, tokenHash: Not(actor.sessionHash) })
    }
    await db.getRepository(AccountGuard).increment({ id: 1 }, 'revision', 1)
    return { bound: true }
  }

  async redeem(value: unknown, actor?: Actor, kind: 'phone' | 'apple' = 'phone') {
    const input = object(value, actor ? ['ticket'] : ['ticket', 'userId'])
    if (typeof input.ticket !== 'string' || !/^[a-f0-9]{64}$/.test(input.ticket)) {
      throw ErrorCode.ACCOUNT_CHOICE_INVALID()
    }
    return this.identity.source.transaction(async (db) => {
      const revision = await this.lock(db)
      const ticket = await db.getRepository(AccountTicket).findOne({ where: { tokenHash: digest(input.ticket as string) }, lock: { mode: 'pessimistic_write' } })
      if (!ticket || ticket.expiresAt.getTime() <= Date.now() || ticket.revision !== revision || ticket.actorHash !== (actor?.sessionHash ?? null)) {
        throw ErrorCode.ACCOUNT_CHOICE_INVALID()
      }
      const credential = await db.getRepository(LoginCredential).findOneByOrFail({ id: ticket.credentialId })
      // Channel configuration is rechecked by the calling route for phone tickets.
      if (credential.kind !== kind) {
        throw ErrorCode.ACCOUNT_CHOICE_INVALID()
      }
      const result = actor ? await this.bind(db, credential.id, actor) : await this.identity.session(db, await this.select(db, credential.id, input.userId), ticket.device)
      await db.getRepository(AccountTicket).delete({ tokenHash: ticket.tokenHash })
      return result
    })
  }

  private async reachable(db: EntityManager, userId: string) {
    const own = await db.getRepository(CredentialAccount).findBy({ userId })
    const links = own.length ? await db.getRepository(CredentialAccount).findBy({ credentialId: In(own.map((l) => l.credentialId)) }) : []
    return [...new Set([userId, ...links.map((l) => l.userId)])]
  }

  async list(actor: Actor) {
    await this.identity.authenticateHash(actor.sessionHash)
    const db = this.identity.source.manager
    const ids = await this.reachable(db, actor.user.id)
    const users = await db.getRepository(AppUserEntity).findBy({ id: In(ids), enabled: true })
    return { accounts: await Promise.all(users.map((u) => this.user(db, u.id))), selectedUserId: actor.user.id }
  }

  async unbind(value: unknown, actor: Actor, available?: { phone: boolean, apple: boolean, wechatAppId?: string }) {
    const input = object(value, ['kind', 'version'])
    if (!['phone', 'wechat', 'apple'].includes(String(input.kind)) || typeof input.version !== 'string') {
      throw ErrorCode.INVALID_ARGUMENTS()
    }
    return this.identity.source.transaction(async (db) => {
      // Serialize with binds/switches so simultaneous removals cannot orphan an account.
      await this.lock(db)
      await this.identity.authenticateHash(actor.sessionHash, db)
      await forbidReviewAssociation(db, [actor.user.id])
      const links = await db.getRepository(CredentialAccount).findBy({ userId: actor.user.id })
      if (input.version !== bindingVersion(links)) {
        throw ErrorCode.ACCOUNT_BINDING_STALE()
      }
      const removing = links.filter((link) => link.kind === input.kind)
      if (!removing.length) {
        throw ErrorCode.ACCOUNT_BINDING_STALE()
      }
      const remaining = links.some((link) => {
        if (link.kind === input.kind) {
          return false
        }
        if (!available) {
          return true
        }
        return link.kind === 'phone' ? available.phone : link.kind === 'apple' ? available.apple : link.kind === 'wechat' && link.scope === available.wechatAppId
      })
      if (!remaining) {
        throw ErrorCode.ACCOUNT_LOGIN_REQUIRED()
      }
      for (const link of removing) {
        await db.getRepository(CredentialAccount).delete({ userId: actor.user.id, credentialId: link.credentialId })
        await db.getRepository(AccountPreference).delete({ userId: actor.user.id, credentialId: link.credentialId })
        if (link.kind === 'apple') {
          await releaseAppleGrant(db, link.credentialId)
        }
      }
      // Keep credential records: a later OAuth login must not recreate removed UnionID links.
      await db.getRepository(UserSessionEntity).delete({ userId: actor.user.id, tokenHash: Not(actor.sessionHash) })
      await db.getRepository(AccountGuard).increment({ id: 1 }, 'revision', 1)
      return { unbound: true }
    })
  }

  async switch(value: unknown, actor: Actor, device: string) {
    const input = object(value, ['userId'])
    return this.identity.source.transaction(async (db) => {
      await this.lock(db)
      await this.identity.authenticateHash(actor.sessionHash, db)
      if (typeof input.userId !== 'string' || !(await this.reachable(db, actor.user.id)).includes(input.userId)) {
        throw ErrorCode.ACCOUNT_CHOICE_INVALID()
      }
      await forbidReviewAssociation(db, [actor.user.id, input.userId])
      const user = await this.user(db, input.userId)
      const own = await db.getRepository(CredentialAccount).findBy({ userId: actor.user.id })
      const target = await db.getRepository(CredentialAccount).findBy({ userId: user.id })
      for (const link of own.filter((l) => target.some((t) => t.credentialId === l.credentialId))) {
        await db.getRepository(AccountPreference).upsert({ credentialId: link.credentialId, userId: user.id }, ['credentialId'])
      }
      const session = await this.identity.session(db, user, device)
      await db.getRepository(UserSessionEntity).delete({ tokenHash: actor.sessionHash })
      return session
    })
  }
}
