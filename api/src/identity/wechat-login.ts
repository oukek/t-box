import type { Actor } from '@t-box/app-server-sdk'
import type { AppUser, UserSession, WechatLoginFlow, WechatLoginResult } from '@t-box/shared'
import type { EntityManager } from 'typeorm'
import type { LoginCredentialRow } from './account-entities.js'
import type { IdentityService } from './service.js'
import type { WechatAccountConfiguration } from './wechat-configuration.js'
import type { WechatFlowRow } from './wechat-entities.js'
import type { WechatProfile } from './wechat-profile.js'
import { randomBytes, randomUUID } from 'node:crypto'
import { object } from '@t-box/server-foundation/input'
import { AppUserEntity, UserSessionEntity } from '@t-box/server-foundation/persistence/identity-entities'
import { isoTime } from '@t-box/server-foundation/time'
import { IsNull, LessThan, Raw } from 'typeorm'
import { digest } from '../admin/crypto.js'
import { PaymentWechatUserEntity } from '../db/records/payments-entities.js'
import { ErrorCode } from '../error-codes.js'
import { CheckoutLinkEntity } from '../payments/checkout-link-entity.js'
import { PromotionService } from '../promotions/service.js'
import { qrChanged } from '../realtime/qr-signals.js'
import { CredentialAccount, LoginCredential, WechatAccountFlow } from './account-entities.js'
import { credentialId } from './accounts.js'
import { WechatBinding } from './phone-entities.js'
import { UserProfileEntity } from './profile-entity.js'
import { forbidReviewAssociation } from './review-accounts.js'

import { WechatAccountEntity, WechatAuthorizationEntity, WechatFlowEntity } from './wechat-entities.js'
import { fetchWechatIdentity, fetchWechatProfile } from './wechat-profile.js'
import { WechatUnionIdentity } from './wechat-union.js'

export const collectorDevice = 'T方舟采集插件 · Chrome'

const ttl = 5 * 60_000
const selected = { id: true, kind: true, appId: true, parentId: true, device: true, status: true, userId: true, sessionCipher: true, expiresAt: true, checkoutTokenHash: true } as const

function credentials(input: Record<string, unknown>) {
  if (typeof input.id !== 'string' || !/^[a-f0-9-]{36}$/.test(input.id) || typeof input.secret !== 'string' || !/^[a-f0-9]{64}$/.test(input.secret)) {
    throw ErrorCode.WECHAT_LOGIN_INVALID()
  }
  return { id: input.id, secretHash: digest(input.secret) }
}

export class WechatLoginService {
  constructor(readonly configuration: WechatAccountConfiguration, private readonly identity: IdentityService, private readonly transport: typeof fetch = fetch, private readonly promotions = new PromotionService(configuration.source, configuration)) {}

  private async account(appId?: string) {
    const account = await this.configuration.runtime()
    if (!account?.enabled || !account.appSecret || (appId && account.appId !== appId)) {
      throw ErrorCode.WECHAT_LOGIN_DISABLED()
    }
    return account
  }

  async start(value: unknown, ip: string, device: string, actor?: Actor): Promise<WechatLoginFlow> {
    this.identity.limit(`wechat-start:${ip}`, 40)
    const input = object(value, ['kind', 'secret', 'parentId', 'checkoutTicket', 'silent', 'promotionToken'])
    const kind = input.kind
    if (typeof kind !== 'string' || !['login', 'qr', 'scan'].includes(kind) || typeof input.secret !== 'string' || !/^[a-f0-9]{64}$/.test(input.secret)) {
      throw ErrorCode.WECHAT_LOGIN_INVALID()
    }
    if (input.silent !== undefined && (typeof input.silent !== 'boolean' || kind === 'qr')) {
      throw ErrorCode.WECHAT_LOGIN_INVALID()
    }
    if (actor && (kind === 'scan' || input.checkoutTicket || input.promotionToken)) {
      throw ErrorCode.WECHAT_LOGIN_INVALID()
    }
    if (actor) {
      await forbidReviewAssociation(this.configuration.source.manager, [actor.user.id])
    }
    const secret = input.secret
    const account = await this.account()
    const db = this.configuration.source.manager
    let checkoutTokenHash: string | null = null
    if (input.checkoutTicket !== undefined) {
      if (kind !== 'login' || typeof input.checkoutTicket !== 'string' || !/^[a-f0-9]{64}$/.test(input.checkoutTicket)) {
        throw ErrorCode.CHECKOUT_LINK_INVALID()
      }
      checkoutTokenHash = digest(input.checkoutTicket)
      const link = await db.getRepository(CheckoutLinkEntity).findOneBy({ tokenHash: checkoutTokenHash })
      if (!link || link.expiresAt.getTime() <= Date.now()) {
        throw ErrorCode.CHECKOUT_LINK_INVALID()
      }
    }
    let parentId: string | null = null
    if (kind === 'scan') {
      if (typeof input.parentId !== 'string' || !/^[a-f0-9-]{36}$/.test(input.parentId)) {
        throw ErrorCode.WECHAT_LOGIN_INVALID()
      }
      const parent = await db.getRepository(WechatFlowEntity).findOneBy({ id: input.parentId, kind: 'qr', appId: account.appId })
      this.valid(parent)
      if (parent.status !== 'pending') {
        throw ErrorCode.WECHAT_LOGIN_BUSY()
      }
      parentId = parent.id
    }
    const parentBinding = parentId ? await db.getRepository(WechatBinding).findOneBy({ flowId: parentId }) : null
    const binding = !!actor || !!parentBinding
    const silent = input.silent && !binding
    await db.getRepository(WechatBinding).delete({ expiresAt: LessThan(new Date(Date.now() - 24 * 60 * 60_000)) })
    await db.getRepository(WechatFlowEntity).delete({ expiresAt: LessThan(new Date(Date.now() - 24 * 60 * 60_000)) })
    const id = randomUUID()
    const state = kind === 'qr' ? undefined : randomBytes(24).toString('hex')
    const expiresAt = new Date(Date.now() + ttl)
    let checkoutOrderId: string | undefined
    await this.configuration.source.transaction(async (db) => {
      if (actor) {
        await this.identity.authenticateHash(actor.sessionHash, db)
        await db.getRepository(WechatBinding).insert({ flowId: id, userId: actor.user.id, sessionHash: actor.sessionHash, expiresAt })
      }
      if (checkoutTokenHash) {
        const links = db.getRepository(CheckoutLinkEntity)
        const link = await links.findOne({ where: { tokenHash: checkoutTokenHash }, lock: { mode: 'pessimistic_write' } })
        if (!link || link.expiresAt.getTime() <= Date.now()) {
          throw ErrorCode.CHECKOUT_LINK_INVALID()
        }
        if (link.payerUserId || (link.scanFlowId && link.stage !== 'cancelled' && (link.scanExpiresAt?.getTime() ?? 0) > Date.now())) {
          throw ErrorCode.CHECKOUT_LINK_BUSY()
        }
        checkoutOrderId = link.orderId
        await links.update({ orderId: link.orderId }, { scanFlowId: id, scanExpiresAt: expiresAt, stage: 'scanned' })
      }
      await db.getRepository(WechatFlowEntity).insert({
        id,
        kind: kind as WechatFlowRow['kind'],
        secretHash: digest(secret),
        stateHash: state ? digest(state) : null,
        appId: account.appId,
        parentId,
        device,
        expiresAt,
        checkoutTokenHash,
      })
      await this.promotions.bindFlow(db, id, input.promotionToken, parentId)
      if (silent) {
        await db.getRepository(WechatAuthorizationEntity).insert({ flowId: id, scope: 'snsapi_base', openidHash: null })
      }
    })
    if (checkoutOrderId) {
      qrChanged(this.configuration.source, `order:${checkoutOrderId}`)
    }
    const result: WechatLoginFlow = { id, kind: kind as WechatFlowRow['kind'], expiresAt: expiresAt.toISOString(), binding }
    if (kind === 'qr') {
      result.qrUrl = `${account.frontendUrl}/?wechatScan=${id}`
    } else {
      result.state = state
      result.authorizationUrl = this.authorizationUrl(account, state!, silent ? 'snsapi_base' : 'snsapi_userinfo')
    }
    return result
  }

  private authorizationUrl(account: { appId: string, frontendUrl: string }, state: string, scope: 'snsapi_base' | 'snsapi_userinfo') {
    const url = new URL('https://open.weixin.qq.com/connect/oauth2/authorize')
    url.search = new URLSearchParams({ appid: account.appId, redirect_uri: `${account.frontendUrl}/`, response_type: 'code', scope, state }).toString()
    url.hash = 'wechat_redirect'
    return url.href
  }

  /** User gesture after silent identification; retain the flow, checkout claim and browser proof. */
  async authorizeProfile(value: unknown): Promise<WechatLoginFlow> {
    const input = object(value, ['id', 'secret'])
    return this.configuration.source.transaction(async (db) => {
      const row = await this.flow(db, input, true)
      const account = await this.account(row.appId)
      const authorization = await db.getRepository(WechatAuthorizationEntity).findOneBy({ flowId: row.id })
      if (row.kind === 'qr' || row.status !== 'pending' || !authorization?.openidHash) {
        throw ErrorCode.WECHAT_LOGIN_INVALID()
      }
      const state = randomBytes(24).toString('hex')
      await db.getRepository(WechatAuthorizationEntity).update({ flowId: row.id }, { scope: 'snsapi_userinfo' })
      await db.getRepository(WechatFlowEntity).update({ id: row.id }, { stateHash: digest(state) })
      return { id: row.id, kind: row.kind, expiresAt: row.expiresAt.toISOString(), state, authorizationUrl: this.authorizationUrl(account, state, 'snsapi_userinfo') }
    })
  }

  private async changed(row: Pick<WechatFlowRow, 'id' | 'parentId'>, checkoutStage?: 'confirming' | 'cancelled') {
    const source = this.configuration.source
    if (checkoutStage) {
      await source.getRepository(CheckoutLinkEntity).update({ scanFlowId: row.id, payerUserId: IsNull() }, { stage: checkoutStage })
    }
    const checkout = await source.getRepository(CheckoutLinkEntity).findOneBy({ scanFlowId: row.id })
    if (checkout) {
      qrChanged(source, `order:${checkout.orderId}`)
    }
    qrChanged(source, `login:${row.id}`)
    if (row.parentId) {
      qrChanged(source, `login:${row.parentId}`)
    }
  }

  private valid(row: WechatFlowRow | null): asserts row is WechatFlowRow {
    if (!row || row.expiresAt.getTime() <= Date.now()) {
      throw ErrorCode.WECHAT_LOGIN_EXPIRED()
    }
  }

  private async flow(db: EntityManager, input: Record<string, unknown>, lock = false) {
    const row = await db.getRepository(WechatFlowEntity).findOne({ where: credentials(input), select: selected, ...(lock ? { lock: { mode: 'pessimistic_write' as const } } : {}) })
    this.valid(row)
    return row
  }

  private async user(db: EntityManager, id: string, _appId: string): Promise<AppUser> {
    const user = await db.getRepository(AppUserEntity).findOneBy({ id, enabled: true })
    if (!user) {
      throw ErrorCode.UNAUTHENTICATED('此账号已停用，请联系管理员')
    }
    const profile = await db.getRepository(UserProfileEntity).findOneBy({ userId: id })
    return { id: user.id, username: user.username, nickname: user.nickname, avatarUrl: profile?.avatarUrl || '', createdAt: isoTime(user.createdAt) }
  }

  private async binding(db: EntityManager, row: Pick<WechatFlowRow, 'id' | 'parentId'>) {
    const binding = await db.getRepository(WechatBinding).findOneBy({ flowId: row.parentId ?? row.id })
    if (binding) {
      const actor = await this.identity.authenticateHash(binding.sessionHash, db)
      if (actor.user.id !== binding.userId || binding.expiresAt.getTime() <= Date.now()) {
        throw ErrorCode.WECHAT_LOGIN_EXPIRED()
      }
    }
    return binding
  }

  /** Caller holds the account guard. Recording provider evidence never creates an account link. */
  private async recordUnion(db: EntityManager, appId: string, openidHash: string, unionid: string) {
    const unions = db.getRepository(WechatUnionIdentity)
    const unionidHash = digest(unionid)
    const known = await unions.findOneBy({ appId, openidHash })
    const sameApp = await unions.findOneBy({ appId, unionidHash })
    if ((known && known.unionidHash !== unionidHash) || (sameApp && sameApp.openidHash !== openidHash)) {
      throw ErrorCode.WECHAT_LOGIN_FAILED('微信身份关联冲突，请重新授权')
    }
    if (!known) {
      await unions.insert({ appId, openidHash, unionidHash, unionidCipher: this.configuration.vault.encrypt(unionid) })
    }
    return unionidHash
  }

  private async upsertUser(db: EntityManager, appId: string, profile: WechatProfile, flowId: string, targetUserId?: string) {
    const openidHash = digest(profile.openid)
    const id = credentialId('wechat', appId, openidHash)
    const existed = await db.getRepository(LoginCredential).existsBy({ id })
    const credential = await this.identity.accounts.credential(db, { kind: 'wechat', scope: appId, identifierHash: openidHash, cipher: this.configuration.vault.encrypt(profile.openid), label: '微信' })
    if (profile.unionid) {
      const unionidHash = await this.recordUnion(db, appId, openidHash, profile.unionid)
      if (!existed && !targetUserId) {
        const related = await db.getRepository(WechatUnionIdentity).findBy({ unionidHash })
        const owners = new Set<string>()
        for (const link of related) {
          if (link.appId === appId) {
            continue
          }
          const links = await db.getRepository(CredentialAccount).findBy({ credentialId: credentialId('wechat', link.appId, link.openidHash) })
          for (const owner of links) {
            owners.add(owner.userId)
          }
        }
        for (const userId of owners) {
          await this.identity.accounts.attach(db, credential, userId)
        }
      }
    }
    let choice = await this.identity.accounts.choice(db, id)
    if (!targetUserId && !choice.accounts.length) {
      // Existing disabled accounts must not be silently replaced by a new account.
      if (await db.getRepository(CredentialAccount).existsBy({ credentialId: id })) {
        throw ErrorCode.UNAUTHENTICATED('此账号已停用')
      }
      const user = await this.identity.createExternal(db, profile.nickname)
      await db.getRepository(UserProfileEntity).insert({ userId: user.id, avatarResourceId: null, avatarUrl: profile.avatarUrl })
      await this.promotions.registerNewUser(db, user.id, flowId)
      await this.identity.accounts.attach(db, credential, user.id)
      choice = await this.identity.accounts.choice(db, id)
    }
    const user = targetUserId ? await this.user(db, targetUserId, appId) : choice.accounts[0]!
    // Existing nicknames and avatars belong to each business account, not the shared WeChat identity.
    return { user, credential }
  }

  async exchange(value: unknown): Promise<WechatLoginResult> {
    const input = object(value, ['id', 'secret', 'state', 'code'])
    if (typeof input.state !== 'string' || !/^[a-f0-9]{48}$/.test(input.state) || typeof input.code !== 'string' || !/^[\w-]{1,256}$/.test(input.code)) {
      throw ErrorCode.WECHAT_LOGIN_INVALID()
    }
    const { row, authorization } = await this.configuration.source.transaction(async (db) => {
      const row = await this.flow(db, input, true)
      const stateMatches = await db.getRepository(WechatFlowEntity).existsBy({ id: row.id, stateHash: digest(input.state as string) })
      if (!stateMatches || row.kind === 'qr') {
        throw ErrorCode.WECHAT_LOGIN_INVALID()
      }
      if (['complete', 'scanned'].includes(row.status)) {
        return { row }
      }
      if (row.status !== 'pending') {
        throw ErrorCode.WECHAT_LOGIN_EXPIRED()
      }
      await db.getRepository(WechatFlowEntity).update({ id: row.id }, { status: 'exchanging' })
      const authorization = await db.getRepository(WechatAuthorizationEntity).findOneBy({ flowId: row.id })
      return { row, authorization }
    })
    if (row.status !== 'pending') {
      return this.poll(input)
    }
    try {
      const account = await this.account(row.appId)
      const silent = authorization?.scope === 'snsapi_base'
      const profile = silent ? null : await fetchWechatProfile(account.appId, account.appSecret, input.code, this.transport)
      const { openid, unionid } = profile ?? await fetchWechatIdentity(account.appId, account.appSecret, input.code, this.transport)
      const openidHash = digest(openid)
      if (profile && authorization && authorization.openidHash !== openidHash) {
        throw ErrorCode.WECHAT_LOGIN_FAILED('两次微信授权的账号不一致，请使用同一个微信重新登录')
      }
      await this.configuration.source.transaction(async (db) => {
        const parent = row.parentId ? await db.getRepository(WechatFlowEntity).findOne({ where: { id: row.parentId }, select: selected, lock: { mode: 'pessimistic_write' } }) : null
        const current = await this.flow(db, input, true)
        if (current.status !== 'exchanging') {
          throw ErrorCode.WECHAT_LOGIN_EXPIRED()
        }
        if (row.kind === 'scan') {
          this.valid(parent)
          if (parent.status !== 'pending' || parent.appId !== row.appId) {
            throw ErrorCode.WECHAT_LOGIN_BUSY()
          }
        }
        // Read bindings only after taking the guard. Under REPEATABLE READ an earlier
        // snapshot can miss a concurrently registered credential even after waiting.
        const revision = await this.identity.accounts.lock(db)
        const configured = await db.getRepository(WechatAccountEntity).findOne({ where: { id: 1 }, lock: { mode: 'pessimistic_write' } })
        if (!configured?.enabled || configured.appId !== row.appId) {
          throw ErrorCode.WECHAT_LOGIN_DISABLED()
        }
        const binding = await this.binding(db, row)
        let user: AppUser
        let credential: LoginCredentialRow
        if (profile) {
          const resolved = await this.upsertUser(db, row.appId, profile, row.id, binding?.userId)
          user = resolved.user
          credential = resolved.credential
        } else {
          const known = await db.getRepository(LoginCredential).findOneBy({ id: credentialId('wechat', configured.appId, openidHash) })
          if (!known) {
            await db.getRepository(WechatAuthorizationEntity).update({ flowId: row.id }, { openidHash })
            await db.getRepository(WechatFlowEntity).update({ id: row.id }, { status: 'pending', stateHash: null })
            return
          }
          credential = known
          const choice = await this.identity.accounts.choice(db, credential.id)
          if (!choice.accounts.length) {
            throw ErrorCode.UNAUTHENTICATED('此账号已停用，请重新授权')
          }
          if (unionid) {
            await this.recordUnion(db, configured.appId, openidHash, unionid)
          }
          user = choice.accounts[0]!
        }
        await db.getRepository(WechatAccountFlow).upsert({ flowId: row.id, credentialId: credential.id, revision }, ['flowId'])
        if (parent) {
          await db.getRepository(WechatAccountFlow).upsert({ flowId: parent.id, credentialId: credential.id, revision }, ['flowId'])
          await db.getRepository(WechatFlowEntity).update({ id: parent.id }, { status: 'scanned', userId: user.id })
          await db.getRepository(WechatFlowEntity).update({ id: row.id }, { status: 'scanned', userId: user.id })
        } else if (binding || (await this.identity.accounts.choice(db, credential.id)).accounts.length > 1) {
          await db.getRepository(WechatFlowEntity).update({ id: row.id }, { status: 'scanned', userId: user.id })
        } else {
          await this.paymentIdentity(db, credential.id, user.id)
          const session = await this.identity.session(db, user, row.device)
          await db.getRepository(WechatFlowEntity).update({ id: row.id }, { status: 'complete', userId: user.id, sessionHash: digest(session.token), sessionCipher: this.configuration.vault.encrypt(JSON.stringify(session)) })
        }
      })
    } catch (error) {
      await this.configuration.source.getRepository(WechatFlowEntity).update({ id: row.id, status: 'exchanging' }, { status: 'failed' })
      await this.changed(row, 'cancelled')
      throw error
    }
    await this.changed(row, 'confirming')
    return this.poll(input)
  }

  async poll(value: unknown): Promise<WechatLoginResult> {
    const input = object(value, ['id', 'secret', 'state', 'code'])
    const db = this.configuration.source.manager
    const row = await this.flow(db, input)
    await this.account(row.appId)
    const result: WechatLoginResult = { status: row.status, kind: row.kind, binding: !!await db.getRepository(WechatBinding).findOneBy({ flowId: row.parentId ?? row.id }) }
    if (row.status === 'pending' && row.kind !== 'qr') {
      const authorization = await db.getRepository(WechatAuthorizationEntity).findOneBy({ flowId: row.id })
      if (authorization?.openidHash) {
        result.requiresProfileAuthorization = true
      }
    }
    if (row.userId && ['scanned', 'complete'].includes(row.status)) {
      result.user = await this.user(db, row.userId, row.appId)
    }
    if (row.parentId) {
      const parent = await db.getRepository(WechatFlowEntity).findOneBy({ id: row.parentId })
      this.valid(parent)
      result.device = parent.device
      if (['complete', 'cancelled'].includes(parent.status)) {
        result.status = parent.status
      }
    }
    if (row.kind !== 'qr' && row.status === 'scanned' && result.status === 'scanned') {
      const access = await db.getRepository(WechatAccountFlow).findOneByOrFail({ flowId: row.id })
      const binding = await this.binding(db, row)
      if (binding) {
        const preview = await this.identity.accounts.preview(db, access.credentialId, await this.identity.authenticateHash(binding.sessionHash, db))
        result.accountChoice = { accounts: preview.accounts, selectedUserId: binding.userId }
        result.bindingChanges = preview.changes
      } else {
        result.accountChoice = await this.identity.accounts.choice(db, access.credentialId)
      }
    }
    if (row.device !== collectorDevice && row.status === 'complete' && result.status === 'complete' && row.sessionCipher) {
      const session = JSON.parse(this.configuration.vault.decrypt(row.sessionCipher)) as UserSession
      const actor = await this.identity.authenticate(session.token)
      result.session = { ...session, user: actor.user }
    }
    return result
  }

  private async paymentIdentity(db: EntityManager, id: string, userId: string) {
    const credential = await db.getRepository(LoginCredential).findOne({ where: { id }, select: { scope: true, cipher: true } })
    if (!credential) {
      throw ErrorCode.ACCOUNT_CHOICE_INVALID()
    }
    await db.getRepository(PaymentWechatUserEntity).upsert({ user_id: userId, app_id: credential.scope, openid_cipher: credential.cipher, updated_at: new Date().toISOString().slice(0, 23).replace('T', ' ') }, ['user_id', 'app_id'])
  }

  async confirm(value: unknown) {
    const input = object(value, ['id', 'secret', 'approve', 'userId'])
    if (typeof input.approve !== 'boolean') {
      throw ErrorCode.WECHAT_LOGIN_INVALID()
    }
    const scanned = await this.flow(this.configuration.source.manager, input)
    if (scanned.kind === 'qr') {
      throw ErrorCode.WECHAT_LOGIN_INVALID()
    }
    await this.account(scanned.appId)
    await this.configuration.source.transaction(async (db) => {
      const parent = scanned.parentId ? await db.getRepository(WechatFlowEntity).findOne({ where: { id: scanned.parentId }, select: selected, lock: { mode: 'pessimistic_write' } }) : null
      if (scanned.parentId) {
        this.valid(parent)
      }
      const scan = await this.flow(db, input, true)
      if (scan.status === 'complete' && (!parent || parent.status === 'complete')) {
        return
      }
      if (scan.status !== 'scanned' || (parent && parent.status !== 'scanned')) {
        throw ErrorCode.WECHAT_LOGIN_BUSY()
      }
      let desktop: UserSession | null = null
      let phone: UserSession | null = null
      let userId = scan.userId
      if (input.approve) {
        const revision = await this.identity.accounts.lock(db)
        const access = await db.getRepository(WechatAccountFlow).findOneByOrFail({ flowId: scan.id })
        if (access.revision !== revision) {
          throw ErrorCode.ACCOUNT_CHOICE_INVALID()
        }
        const binding = await this.binding(db, scan)
        let user: AppUser
        if (binding) {
          const actor = await this.identity.authenticateHash(binding.sessionHash, db)
          await this.identity.accounts.bind(db, access.credentialId, actor)
          user = await this.user(db, binding.userId, scan.appId)
        } else {
          const choice = await this.identity.accounts.choice(db, access.credentialId)
          user = await this.identity.accounts.select(db, access.credentialId, input.userId ?? (choice.accounts.length === 1 ? choice.accounts[0]!.id : undefined))
        }
        userId = user.id
        await this.paymentIdentity(db, access.credentialId, user.id)
        if (parent) {
          desktop = await this.identity.session(db, user, parent.device)
        }
        phone = await this.identity.session(db, user, scan.device)
      }
      const status = input.approve ? 'complete' : 'cancelled'
      if (parent) {
        await db.getRepository(WechatFlowEntity).update({ id: parent.id }, { status, userId, sessionHash: desktop ? digest(desktop.token) : null, sessionCipher: desktop ? this.configuration.vault.encrypt(JSON.stringify(desktop)) : null })
      }
      await db.getRepository(WechatFlowEntity).update({ id: scan.id }, { status, userId, sessionHash: phone ? digest(phone.token) : null, sessionCipher: phone ? this.configuration.vault.encrypt(JSON.stringify(phone)) : null })
    })
    await this.changed(scanned)
    return this.poll({ id: input.id, secret: input.secret })
  }

  /** The browser proof binds approval and one-time redemption to one extension attempt. */
  async approveCollector(value: unknown, token: string) {
    const input = object(value, ['id', 'secret', 'userId'])
    await this.configuration.source.transaction(async (db) => {
      const row = await this.flow(db, input, true)
      await this.account(row.appId)
      const actor = await this.identity.authenticate(token, db)
      if (row.kind !== 'qr' || row.device !== collectorDevice || row.status !== 'pending' || input.userId !== actor.user.id) {
        throw ErrorCode.WECHAT_LOGIN_INVALID()
      }
      const session = await this.identity.session(db, actor.user, collectorDevice)
      await db.getRepository(WechatFlowEntity).update({ id: row.id }, { status: 'complete', userId: actor.user.id, sessionHash: digest(session.token), sessionCipher: this.configuration.vault.encrypt(JSON.stringify(session)) })
    })
    qrChanged(this.configuration.source, `login:${String(input.id)}`)
  }

  async redeemCollector(value: unknown): Promise<UserSession> {
    const input = object(value, ['id', 'secret'])
    return this.configuration.source.transaction(async (db) => {
      const row = await this.flow(db, input, true)
      await this.account(row.appId)
      if (row.kind !== 'qr' || row.device !== collectorDevice || row.status !== 'complete' || !row.sessionCipher) {
        throw ErrorCode.WECHAT_LOGIN_INVALID()
      }
      const session = JSON.parse(this.configuration.vault.decrypt(row.sessionCipher)) as UserSession
      const actor = await this.identity.authenticate(session.token, db)
      await db.getRepository(WechatFlowEntity).update({ id: row.id }, { sessionCipher: null })
      return { ...session, user: actor.user }
    })
  }

  async cancel(value: unknown) {
    const input = object(value, ['id', 'secret'])
    const cancelled = await this.configuration.source.transaction(async (db) => {
      const row = await this.flow(db, input, true)
      if (row.kind !== 'qr') {
        throw ErrorCode.WECHAT_LOGIN_INVALID()
      }
      if (row.device === collectorDevice && row.status === 'complete' && row.sessionCipher) {
        const session = JSON.parse(this.configuration.vault.decrypt(row.sessionCipher)) as UserSession
        await db.getRepository(UserSessionEntity).delete({ tokenHash: digest(session.token) })
        await db.getRepository(WechatFlowEntity).update({ id: row.id }, { status: 'cancelled', sessionCipher: null })
      } else {
        await db.getRepository(WechatFlowEntity).update({ id: row.id, status: Raw((column) => `${column} IN ('pending','scanned')`) }, { status: 'cancelled', sessionCipher: null })
      }
      return row
    })
    await this.changed(cancelled)
  }
}
