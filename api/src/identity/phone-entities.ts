import { EntitySchema } from 'typeorm'

export const PhoneIdentity = new EntitySchema<{ phoneHash: string, userId: string, phoneCipher: string, masked: string }>({
  name: 'PhoneIdentity',
  tableName: 'phone_identities',
  columns: {
    phoneHash: { type: 'char', length: 64, name: 'phone_hash', primary: true },
    userId: { type: 'char', length: 36, name: 'user_id', unique: true },
    phoneCipher: { type: 'text', name: 'phone_cipher', select: false },
    masked: { type: 'varchar', length: 24 },
  },
})
export interface PhoneChallengeRow {
  id: string
  phoneHash: string
  codeHash: string
  purpose: 'login' | 'bind'
  sessionHash: string | null
  attempts: number
  sent: boolean
  consumed: boolean
  expiresAt: Date
}
export const PhoneChallenge = new EntitySchema<PhoneChallengeRow>({
  name: 'PhoneChallenge',
  tableName: 'phone_challenges',
  columns: {
    id: { type: 'char', length: 36, primary: true },
    phoneHash: { type: 'char', length: 64, name: 'phone_hash' },
    codeHash: { type: 'char', length: 64, name: 'code_hash', select: false },
    purpose: { type: 'varchar', length: 8 },
    sessionHash: { type: 'char', length: 64, name: 'session_hash', nullable: true },
    attempts: { type: 'int', default: 0 },
    sent: { type: Boolean, default: false },
    consumed: { type: Boolean, default: false },
    expiresAt: { type: 'datetime', precision: 3, name: 'expires_at' },
  },
  indices: [{ columns: ['expiresAt'] }, { columns: ['phoneHash'] }],
})
export const PhoneRate = new EntitySchema<{ id: string, count: number, expiresAt: Date }>({
  name: 'PhoneRate',
  tableName: 'phone_rates',
  columns: {
    id: { type: 'char', length: 64, primary: true },
    count: { type: 'int', default: 0 },
    expiresAt: { type: 'datetime', precision: 3, name: 'expires_at' },
  },
  indices: [{ columns: ['expiresAt'] }],
})
export const WechatBinding = new EntitySchema<{ flowId: string, userId: string, sessionHash: string, profileCipher: string | null, expiresAt: Date }>({
  name: 'WechatBinding',
  tableName: 'wechat_bindings',
  columns: {
    flowId: { type: 'char', length: 36, primary: true, name: 'flow_id' },
    userId: { type: 'char', length: 36, name: 'user_id' },
    sessionHash: { type: 'char', length: 64, name: 'session_hash' },
    profileCipher: { type: 'text', name: 'profile_cipher', nullable: true, select: false },
    expiresAt: { type: 'datetime', precision: 3, name: 'expires_at' },
  },
  indices: [{ columns: ['userId'] }],
})
export const phoneIdentityEntities = [PhoneIdentity, PhoneChallenge, PhoneRate, WechatBinding]
export const phoneIdentityExtension = {
  id: '2026-12-03-phone-identities',
  tables: [
    `CREATE TABLE phone_identities (
      phone_hash char(64) NOT NULL PRIMARY KEY,
      user_id char(36) NOT NULL,
      phone_cipher text NOT NULL,
      masked varchar(24) NOT NULL,
      UNIQUE KEY phone_identity_user(user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE phone_challenges (
      id char(36) NOT NULL PRIMARY KEY,
      phone_hash char(64) NOT NULL,
      code_hash char(64) NOT NULL,
      purpose varchar(8) NOT NULL,
      session_hash char(64) DEFAULT NULL,
      attempts int NOT NULL DEFAULT 0,
      sent tinyint(1) NOT NULL DEFAULT 0,
      consumed tinyint(1) NOT NULL DEFAULT 0,
      expires_at datetime(3) NOT NULL,
      KEY phone_challenge_expiry(expires_at),
      KEY phone_challenge_phone(phone_hash)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE phone_rates (
      id char(64) NOT NULL PRIMARY KEY,
      count int NOT NULL DEFAULT 0,
      expires_at datetime(3) NOT NULL,
      KEY phone_rate_expiry(expires_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE wechat_bindings (
      flow_id char(36) NOT NULL PRIMARY KEY,
      user_id char(36) NOT NULL,
      session_hash char(64) NOT NULL,
      profile_cipher text DEFAULT NULL,
      expires_at datetime(3) NOT NULL,
      KEY wechat_binding_user(user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  ],
}
