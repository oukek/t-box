import type { Actor } from '@t-box/app-server-sdk'
import type { EntityManager } from 'typeorm'
import type { IdentityService } from './service.js'
import type { SmsConfiguration } from './sms.js'
import { createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import { object } from '@t-box/server-foundation/input'
import { LessThan } from 'typeorm'
import { createVault } from '../admin/crypto.js'
import { ErrorCode } from '../error-codes.js'
import { CredentialAccount, LoginCredential } from './account-entities.js'
import { bindingVersion } from './accounts.js'
import { PhoneChallenge, PhoneRate } from './phone-entities.js'
import { forbidReviewAssociation, ReviewAccount, ReviewAccountService } from './review-accounts.js'
import { sendSms, smsConfiguration } from './sms.js'

export function normalizePhone(value: unknown) {
  if (typeof value !== 'string' || value.length > 32) {
    throw ErrorCode.PHONE_INVALID()
  }
  const phone = value.trim().replace(/[ -]/g, '').replace(/^(?:\+86|0086)/, '')
  if (!/^1[3-9]\d{9}$/.test(phone)) {
    throw ErrorCode.PHONE_INVALID()
  }
  return phone
}
export class PhoneLoginService {
  readonly reviews: ReviewAccountService
  private readonly vault
  constructor(private readonly identity: IdentityService, private readonly key: Buffer, private readonly configuration: () => SmsConfiguration | undefined | Promise<SmsConfiguration | undefined> = smsConfiguration, private readonly sender = sendSms) {
    this.vault = createVault(key)
    this.reviews = new ReviewAccountService(identity, key)
  }

  async enabled() {
    try {
      return !!(await this.configuration())
    } catch {
      return false
    }
  }

  async loginAvailable() {
    return await this.enabled() || await this.identity.source.getRepository(ReviewAccount).existsBy({ enabled: true })
  }

  private hash(value: string) {
    return createHmac('sha256', this.key).update('phone-login:' + value).digest('hex')
  }

  async status(actor: Actor) {
    await this.identity.authenticateHash(actor.sessionHash)
    const links = await this.identity.source.getRepository(CredentialAccount).findBy({ userId: actor.user.id })
    const phoneLink = links.find((l) => l.kind === 'phone')
    const phone = phoneLink ? await this.identity.source.getRepository(LoginCredential).findOneBy({ id: phoneLink.credentialId }) : null
    const wechat = links.some((l) => l.kind === 'wechat')
    const review = await this.identity.source.getRepository(ReviewAccount).existsBy({ userId: actor.user.id })
    return { phone: phone?.label ?? null, wechat, apple: links.some((link) => link.kind === 'apple'), review, smsEnabled: !review && await this.enabled(), bindingVersion: bindingVersion(links) }
  }

  private async limit(db: EntityManager, key: string, max: number, duration: number) {
    const repo = db.getRepository(PhoneRate)
    const id = this.hash('rate:' + key)
    await repo.createQueryBuilder().insert().values({ id, count: 0, expiresAt: new Date(Date.now() + duration) }).orIgnore().execute()
    const row = await repo.findOneOrFail({ where: { id }, lock: { mode: 'pessimistic_write' } })
    const count = row.expiresAt.getTime() <= Date.now() ? 0 : row.count
    if (count >= max) {
      throw ErrorCode.RATE_LIMIT('验证码请求过于频繁，请稍后再试')
    }
    await repo.update({ id }, { count: count + 1, ...(count === 0 ? { expiresAt: new Date(Date.now() + duration) } : {}) })
  }

  async send(value: unknown, ip: string, actor?: Actor) {
    const input = object(value, ['phone'])
    const phone = normalizePhone(input.phone)
    const phoneHash = this.hash(phone)
    if (actor) {
      await forbidReviewAssociation(this.identity.source.manager, [actor.user.id])
    }
    const review = await this.identity.source.getRepository(ReviewAccount).findOneBy({ phoneHash })
    if (review) {
      if (actor) {
        throw ErrorCode.REVIEW_ACCOUNT_ISOLATED()
      }
      if (!review.enabled) {
        throw ErrorCode.PHONE_CODE_INVALID()
      }
      this.identity.limit('review-send:' + ip, 20)
      // No SMS, no fixed-code disclosure, and no indication of account type.
      return { id: randomUUID(), expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(), retryAfter: 60 }
    }
    const config = await this.configuration()
    if (!config) {
      throw ErrorCode.SMS_DISABLED()
    }
    const id = randomUUID()
    const code = randomInt(0, 1000000).toString().padStart(6, '0')
    const expiresAt = new Date(Date.now() + 5 * 60_000)
    await this.identity.source.transaction(async (db) => {
      if (actor) {
        await this.identity.authenticateHash(actor.sessionHash, db)
      }
      // All instances share limits in MySQL, including failures and ambiguous timeouts.
      await this.limit(db, 'global', config.dailyLimit, 24 * 60 * 60_000)
      await this.limit(db, 'ip:' + ip, 20, 60 * 60_000)
      await this.limit(db, 'phone-day:' + phoneHash, 10, 24 * 60 * 60_000)
      await this.limit(db, 'phone-minute:' + phoneHash, 1, 60_000)
      await db.getRepository(PhoneChallenge).insert({ id, phoneHash, purpose: actor ? 'bind' : 'login', sessionHash: actor?.sessionHash ?? null, codeHash: this.hash(id + ':' + code), expiresAt })
    })
    await this.sender(config, phone, code)
    await this.identity.source.getRepository(PhoneChallenge).update({ id }, { sent: true })
    await this.identity.source.getRepository(PhoneChallenge).delete({ expiresAt: LessThan(new Date(Date.now() - 86400000)) })
    await this.identity.source.getRepository(PhoneRate).delete({ expiresAt: LessThan(new Date(Date.now() - 86400000)) })
    return { id, expiresAt: expiresAt.toISOString(), retryAfter: 60 }
  }

  async verify(value: unknown, ip: string, device: string, actor?: Actor) {
    this.identity.limit('phone-verify:' + ip, 30)
    const input = object(value, ['phone', 'id', 'code'])
    const phone = normalizePhone(input.phone)
    if (actor) {
      await forbidReviewAssociation(this.identity.source.manager, [actor.user.id])
    }
    const reviewHash = this.hash(phone)
    if (await this.identity.source.getRepository(ReviewAccount).existsBy({ phoneHash: reviewHash })) {
      if (actor) {
        throw ErrorCode.REVIEW_ACCOUNT_ISOLATED()
      }
      if (typeof input.code !== 'string' || !/^\d{6}$/.test(input.code)) {
        throw ErrorCode.PHONE_CODE_INVALID()
      }
      return this.reviews.login(reviewHash, input.code, device)
    }
    if (!await this.enabled()) {
      throw ErrorCode.SMS_DISABLED()
    }
    if (typeof input.id !== 'string' || !/^[a-f0-9-]{36}$/.test(input.id) || typeof input.code !== 'string' || !/^\d{6}$/.test(input.code)) {
      throw ErrorCode.PHONE_CODE_INVALID()
    }
    const { id, code } = input
    const phoneHash = this.hash(phone)
    const result = await this.identity.source.transaction(async (db) => {
      if (actor) {
        await this.identity.authenticateHash(actor.sessionHash, db)
      }
      const row = await db.getRepository(PhoneChallenge).findOne({ where: { id }, select: { id: true, phoneHash: true, codeHash: true, purpose: true, sessionHash: true, sent: true, consumed: true, expiresAt: true, attempts: true }, lock: { mode: 'pessimistic_write' } })
      if (!row || !row.sent || row.consumed || row.expiresAt.getTime() <= Date.now() || row.attempts >= 5 || row.phoneHash !== phoneHash || row.purpose !== (actor ? 'bind' : 'login') || row.sessionHash !== (actor?.sessionHash ?? null)) {
        return null
      }
      // Commit failed attempts instead of rolling them back by throwing inside the transaction.
      await db.getRepository(PhoneChallenge).increment({ id }, 'attempts', 1)
      if (!timingSafeEqual(Buffer.from(row.codeHash, 'hex'), Buffer.from(this.hash(id + ':' + code), 'hex'))) {
        return null
      }
      await this.identity.accounts.lock(db)
      const credential = await this.identity.accounts.credential(db, { kind: 'phone', scope: '', identifierHash: phoneHash, cipher: this.vault.encrypt(phone), label: phone.slice(0, 3) + '****' + phone.slice(-4) })
      if (!actor && !await db.getRepository(CredentialAccount).existsBy({ credentialId: credential.id })) {
        const user = await this.identity.createExternal(db, '用户' + phone.slice(-4), 'phone')
        await this.identity.accounts.attach(db, credential, user.id)
      }
      await db.getRepository(PhoneChallenge).update({ id }, { consumed: true })
      return actor ? this.identity.accounts.binding(db, credential.id, actor) : this.identity.accounts.login(db, credential.id, device)
    })
    if (!result) {
      throw ErrorCode.PHONE_CODE_INVALID()
    }
    return result
  }
}
