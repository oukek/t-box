import type { DataSource } from 'typeorm'
import type { createVault } from '../admin/crypto.js'
import { object } from '@t-box/server-foundation/input'
import { EntitySchema } from 'typeorm'
import { ErrorCode } from '../error-codes.js'
import { smsConfiguration } from './sms.js'

export const PhoneSettings = new EntitySchema<{ id: number, revision: number, enabled: boolean, configCipher: string, updatedBy: string | null }>({
  name: 'PhoneSettings',
  tableName: 'phone_settings',
  columns: {
    id: { type: 'int', primary: true },
    revision: { type: 'int', default: 0 },
    enabled: { type: Boolean, default: false },
    configCipher: { type: 'text', name: 'config_cipher', select: false },
    updatedBy: { type: 'char', length: 36, name: 'updated_by', nullable: true },
  },
})
export const phoneSettingsExtension = {
  id: '2026-12-03-phone-settings',
  tables: [`CREATE TABLE phone_settings (
    id int NOT NULL PRIMARY KEY,
    revision int NOT NULL DEFAULT 0,
    enabled tinyint(1) NOT NULL DEFAULT 0,
    config_cipher text NOT NULL,
    updated_by char(36) DEFAULT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`],
}
const defaults = { accessKeyId: '', accessKeySecret: '', signName: '', templateCode: '', codeParameter: 'code', dailyLimit: 100 }
export class PhoneConfiguration {
  constructor(private readonly source: DataSource, private readonly vault: ReturnType<typeof createVault>) {}
  private async read() {
    const row = await this.source.getRepository(PhoneSettings).findOne({ where: { id: 1 }, select: { id: true, revision: true, enabled: true, configCipher: true } })
    return { ...defaults, ...(row ? (JSON.parse(this.vault.decrypt(row.configCipher)) as typeof defaults) : {}), enabled: row?.enabled ?? false, revision: row?.revision ?? 0 }
  }

  async view() {
    const { accessKeySecret, ...view } = await this.read()
    return { ...view, hasAccessKeySecret: !!accessKeySecret }
  }

  async runtime() {
    const config = await this.read()
    return smsConfiguration({ SMS_ENABLED: String(config.enabled), SMS_ACCESS_KEY_ID: config.accessKeyId, SMS_ACCESS_KEY_SECRET: config.accessKeySecret, SMS_SIGN_NAME: config.signName, SMS_TEMPLATE_CODE: config.templateCode, SMS_CODE_PARAMETER: config.codeParameter, SMS_DAILY_LIMIT: String(config.dailyLimit) })
  }

  async save(value: unknown, administratorId: string) {
    const input = object(value, ['enabled', 'revision', 'accessKeyId', 'accessKeySecret', 'hasAccessKeySecret', 'signName', 'templateCode', 'codeParameter', 'dailyLimit'])
    if (typeof input.enabled !== 'boolean' || !Number.isSafeInteger(input.revision) || typeof input.dailyLimit !== 'number' || !Number.isSafeInteger(input.dailyLimit) || input.dailyLimit < 1 || input.dailyLimit > 100000 || ['accessKeyId', 'signName', 'templateCode', 'codeParameter'].some((key) => typeof input[key] !== 'string' || (input[key] as string).length > 128) || (input.accessKeySecret !== undefined && (typeof input.accessKeySecret !== 'string' || input.accessKeySecret.length > 256))) {
      throw ErrorCode.SMS_CONFIG_INVALID()
    }
    await this.source.transaction(async (db) => {
      const repo = db.getRepository(PhoneSettings)
      await repo.createQueryBuilder().insert().values({ id: 1, revision: 0, enabled: false, configCipher: this.vault.encrypt(JSON.stringify(defaults)) }).orIgnore().execute()
      const old = await repo.findOneOrFail({ where: { id: 1 }, select: { id: true, revision: true, configCipher: true }, lock: { mode: 'pessimistic_write' } })
      if (old.revision !== input.revision) {
        throw ErrorCode.SMS_CONFIG_STALE()
      }
      const previous = JSON.parse(this.vault.decrypt(old.configCipher)) as typeof defaults
      const config = { accessKeyId: (input.accessKeyId as string).trim(), accessKeySecret: (input.accessKeySecret as string | undefined)?.trim() || '', signName: (input.signName as string).trim(), templateCode: (input.templateCode as string).trim(), codeParameter: (input.codeParameter as string).trim(), dailyLimit: input.dailyLimit as number }
      if (!config.accessKeySecret && config.accessKeyId === previous.accessKeyId) {
        config.accessKeySecret = previous.accessKeySecret
      }
      if (input.enabled) {
        try {
          smsConfiguration({ SMS_ENABLED: 'true', SMS_ACCESS_KEY_ID: config.accessKeyId, SMS_ACCESS_KEY_SECRET: config.accessKeySecret, SMS_SIGN_NAME: config.signName, SMS_TEMPLATE_CODE: config.templateCode, SMS_CODE_PARAMETER: config.codeParameter, SMS_DAILY_LIMIT: String(config.dailyLimit) })
        } catch {
          throw ErrorCode.SMS_CONFIG_INVALID()
        }
      }
      await repo.update({ id: 1 }, { enabled: input.enabled as boolean, revision: old.revision + 1, configCipher: this.vault.encrypt(JSON.stringify(config)), updatedBy: administratorId })
    })
    return this.view()
  }
}
