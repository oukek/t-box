import type { EntityManager } from 'typeorm'
import type { IdentityService } from './service.js'
import { createHmac } from 'node:crypto'
import { object } from '@t-box/server-foundation/input'
import { AppUserEntity, UserSessionEntity } from '@t-box/server-foundation/persistence/identity-entities'
import { EntitySchema, In } from 'typeorm'
import { createVault, hashPassword, verifyPassword } from '../admin/crypto.js'
import { ErrorCode } from '../error-codes.js'
import { CredentialAccount, LoginCredential } from './account-entities.js'
import { credentialId } from './accounts.js'
import { AccountDeactivation } from './deactivation-entities.js'

export interface ReviewAccountRow { userId: string, phoneHash: string, phoneCipher: string, codeHash: string, enabled: boolean, failures: number, lockedUntil: Date | null, revision: number, updatedBy: string }
export const ReviewAccount = new EntitySchema<ReviewAccountRow>({ name: 'ReviewAccount', tableName: 'review_accounts', columns: {
  userId: { type: 'char', length: 36, name: 'user_id', primary: true },
  phoneHash: { type: 'char', length: 64, name: 'phone_hash', unique: true },
  phoneCipher: { type: 'text', name: 'phone_cipher', select: false },
  codeHash: { type: 'varchar', length: 200, name: 'code_hash', select: false },
  enabled: { type: Boolean, default: true },
  failures: { type: 'int', default: 0 },
  lockedUntil: { type: 'datetime', precision: 3, name: 'locked_until', nullable: true },
  revision: { type: 'int', default: 0 },
  updatedBy: { type: 'char', length: 36, name: 'updated_by' },
} })
export const reviewAccountsExtension = { id: '2026-12-03-review-accounts', tables: [`CREATE TABLE review_accounts (
  user_id char(36) NOT NULL PRIMARY KEY, phone_hash char(64) NOT NULL, phone_cipher text NOT NULL,
  code_hash varchar(200) NOT NULL, enabled tinyint(1) NOT NULL DEFAULT 1, failures int NOT NULL DEFAULT 0,
  locked_until datetime(3) DEFAULT NULL, revision int NOT NULL DEFAULT 0, updated_by char(36) NOT NULL,
  UNIQUE KEY review_phone(phone_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`] }

export async function forbidReviewAssociation(db: EntityManager, userIds: string[]) {
  if (userIds.length && await db.getRepository(ReviewAccount).existsBy({ userId: In(userIds) })) {
    throw ErrorCode.REVIEW_ACCOUNT_ISOLATED()
  }
}
export class ReviewAccountService {
  private readonly vault
  constructor(private readonly identity: IdentityService, private readonly key: Buffer) {
    this.vault = createVault(key)
  }

  phoneHash(phone: string) {
    return createHmac('sha256', this.key).update('phone-login:' + phone).digest('hex')
  }

  private codeSecret(phoneHash: string, code: string) {
    return createHmac('sha256', this.key).update(`review-code:${phoneHash}:${code}`).digest('hex')
  }

  async list() {
    const rows = await this.identity.source.getRepository(ReviewAccount).find({ select: { userId: true, phoneCipher: true, enabled: true, revision: true, lockedUntil: true } })
    return Promise.all(rows.map(async (row) => ({ userId: row.userId, phone: this.vault.decrypt(row.phoneCipher), enabled: row.enabled, revision: row.revision, lockedUntil: row.lockedUntil, nickname: (await this.identity.source.getRepository(AppUserEntity).findOneBy({ id: row.userId }))?.nickname || '' })))
  }

  async create(value: unknown, administratorId: string) {
    const input = object(value, ['phone', 'code', 'nickname'])
    if (typeof input.phone !== 'string' || !/^1[3-9]\d{9}$/.test(input.phone) || typeof input.code !== 'string' || !/^\d{6}$/.test(input.code) || typeof input.nickname !== 'string' || !input.nickname.trim() || input.nickname.length > 40) {
      throw ErrorCode.REVIEW_ACCOUNT_INVALID()
    }
    const phone = input.phone
    const phoneHash = this.phoneHash(phone)
    const codeHash = await hashPassword(this.codeSecret(phoneHash, input.code))
    await this.identity.source.transaction(async (db) => {
      await this.identity.accounts.lock(db)
      const previous = await db.getRepository(ReviewAccount).findOneBy({ phoneHash })
      const permanentlyStopped = previous && await db.getRepository(AccountDeactivation).existsBy({ userId: previous.userId })
      const id = credentialId('phone', '', phoneHash)
      if (await db.getRepository(CredentialAccount).existsBy({ credentialId: id }) || (!permanentlyStopped && (previous || await db.getRepository(LoginCredential).existsBy({ id })))) {
        throw ErrorCode.REVIEW_ACCOUNT_INVALID('手机号已使用，不能将现有账号改为审核账号')
      }
      if (previous && permanentlyStopped) {
        // Replace only the review login configuration. Never reactivate its former user.
        await db.getRepository(ReviewAccount).delete({ userId: previous.userId })
      }
      const user = await this.identity.createExternal(db, (input.nickname as string).trim(), 'phone')
      const credential = await this.identity.accounts.credential(db, { kind: 'phone', scope: '', identifierHash: phoneHash, cipher: this.vault.encrypt(phone), label: phone.slice(0, 3) + '****' + phone.slice(-4) })
      await this.identity.accounts.attach(db, credential, user.id)
      await db.getRepository(ReviewAccount).insert({ userId: user.id, phoneHash, phoneCipher: this.vault.encrypt(phone), codeHash, enabled: true, updatedBy: administratorId })
    })
    return this.list()
  }

  async update(userId: string, value: unknown, administratorId: string) {
    const input = object(value, ['code', 'enabled', 'revision'])
    if (typeof input.enabled !== 'boolean' || !Number.isSafeInteger(input.revision) || (input.code !== undefined && (typeof input.code !== 'string' || (input.code !== '' && !/^\d{6}$/.test(input.code))))) {
      throw ErrorCode.REVIEW_ACCOUNT_INVALID()
    }
    await this.identity.source.transaction(async (db) => {
      await this.identity.accounts.lock(db)
      if (await db.getRepository(AccountDeactivation).existsBy({ userId })) {
        throw ErrorCode.REVIEW_ACCOUNT_INVALID('账号已永久停用，不能恢复或修改验证码')
      }
      const row = await db.getRepository(ReviewAccount).findOne({ where: { userId }, lock: { mode: 'pessimistic_write' } })
      if (!row || row.revision !== input.revision) {
        throw ErrorCode.ACCOUNT_CHOICE_INVALID()
      }
      const codeHash = input.code ? await hashPassword(this.codeSecret(row.phoneHash, input.code as string)) : undefined
      await db.getRepository(ReviewAccount).update({ userId }, { enabled: input.enabled as boolean, ...(codeHash ? { codeHash } : {}), failures: 0, lockedUntil: null, revision: row.revision + 1, updatedBy: administratorId })
      await db.getRepository(AppUserEntity).update({ id: userId }, { enabled: input.enabled as boolean })
      await db.getRepository(UserSessionEntity).delete({ userId })
    })
    return this.list()
  }

  async login(phoneHash: string, code: string, device: string) {
    const result = await this.identity.source.transaction(async (db) => {
      await this.identity.accounts.lock(db)
      const row = await db.getRepository(ReviewAccount).findOne({ where: { phoneHash }, select: { userId: true, enabled: true, failures: true, lockedUntil: true, codeHash: true }, lock: { mode: 'pessimistic_write' } })
      if (!row || !row.enabled || (row.lockedUntil && row.lockedUntil.getTime() > Date.now())) {
        return null
      }
      if (!await verifyPassword(this.codeSecret(phoneHash, code), row.codeHash)) {
        const failures = row.lockedUntil ? 1 : row.failures + 1
        await db.getRepository(ReviewAccount).update({ userId: row.userId }, { failures, lockedUntil: failures >= 5 ? new Date(Date.now() + 15 * 60_000) : null })
        return null
      }
      await db.getRepository(ReviewAccount).update({ userId: row.userId }, { failures: 0, lockedUntil: null })
      return this.identity.session(db, await this.identity.accounts.user(db, row.userId), device)
    })
    if (!result) {
      throw ErrorCode.PHONE_CODE_INVALID()
    }
    return result
  }
}
