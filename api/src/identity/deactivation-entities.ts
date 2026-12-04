import type { EntityManager } from 'typeorm'
import { AppUserEntity } from '@t-box/server-foundation/persistence/identity-entities'
import { EntitySchema } from 'typeorm'
import { ErrorCode } from '../error-codes.js'

/** A permanent tombstone, separate from the reversible administrative enabled flag. */
export const AccountDeactivation = new EntitySchema<{ userId: string, createdAt: Date }>({
  name: 'AccountDeactivation',
  tableName: 'account_deactivations',
  columns: {
    userId: { type: 'char', length: 36, primary: true, name: 'user_id' },
    createdAt: { type: 'datetime', precision: 3, name: 'created_at' },
  },
})
export const DeactivationTicket = new EntitySchema<{ hash: string, userId: string, sessionHash: string, revision: number, expiresAt: Date }>({
  name: 'DeactivationTicket',
  tableName: 'account_deactivation_tickets',
  columns: {
    hash: { type: 'char', length: 64, primary: true },
    userId: { type: 'char', length: 36, name: 'user_id' },
    sessionHash: { type: 'char', length: 64, name: 'session_hash' },
    revision: { type: 'int' },
    expiresAt: { type: 'datetime', precision: 3, name: 'expires_at' },
  },
})
export const deactivationExtension = {
  id: '2026-12-03-permanent-account-deactivation',
  tables: [
    `CREATE TABLE account_deactivations (
      user_id char(36) NOT NULL PRIMARY KEY, created_at datetime(3) NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE account_deactivation_tickets (
      hash char(64) NOT NULL PRIMARY KEY, user_id char(36) NOT NULL, session_hash char(64) NOT NULL,
      revision int NOT NULL, expires_at datetime(3) NOT NULL, KEY expiry(expires_at), KEY ticket_user(user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  ],
}

export async function assertAccountActive(db: EntityManager, userId: string, lock = false) {
  const user = await db.getRepository(AppUserEntity).findOne({
    where: { id: userId },
    ...(lock && db.queryRunner?.isTransactionActive ? { lock: { mode: 'pessimistic_write' as const } } : {}),
  })
  if (!user?.enabled || await db.getRepository(AccountDeactivation).existsBy({ userId })) {
    throw ErrorCode.UNAUTHENTICATED('此账号已停用，不能恢复登录')
  }
  return user
}
