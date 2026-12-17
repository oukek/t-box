import { EntitySchema } from 'typeorm'

export interface LoginCredentialRow { id: string, kind: 'phone' | 'wechat' | 'apple', scope: string, identifierHash: string, cipher: string, label: string }
export const LoginCredential = new EntitySchema<LoginCredentialRow>({
  name: 'LoginCredential',
  tableName: 'login_credentials',
  columns: {
    id: { type: 'char', length: 64, primary: true },
    kind: { type: 'varchar', length: 8 },
    scope: { type: 'varchar', length: 64 },
    identifierHash: { type: 'char', length: 64, name: 'identifier_hash' },
    cipher: { type: 'text', select: false },
    label: { type: 'varchar', length: 100 },
  },
  indices: [{ columns: ['kind', 'scope', 'identifierHash'], unique: true }],
})
export const CredentialAccount = new EntitySchema<{ credentialId: string, userId: string, kind: string, scope: string }>({
  name: 'CredentialAccount',
  tableName: 'credential_accounts',
  columns: {
    credentialId: { type: 'char', length: 64, name: 'credential_id', primary: true },
    userId: { type: 'char', length: 36, name: 'user_id', primary: true },
    kind: { type: 'varchar', length: 8 },
    scope: { type: 'varchar', length: 64 },
  },
  indices: [{ columns: ['userId', 'kind', 'scope'], unique: true }],
})
export const AccountGuard = new EntitySchema<{ id: number, revision: number }>({ name: 'AccountGuard', tableName: 'account_identity_guard', columns: { id: { type: 'int', primary: true }, revision: { type: 'int', default: 0 } } })
export const AccountPreference = new EntitySchema<{ credentialId: string, userId: string }>({ name: 'AccountPreference', tableName: 'account_login_preferences', columns: { credentialId: { type: 'char', length: 64, name: 'credential_id', primary: true }, userId: { type: 'char', length: 36, name: 'user_id' } } })
export interface AccountTicketRow { tokenHash: string, credentialId: string, actorHash: string | null, revision: number, device: string, expiresAt: Date }
export const AccountTicket = new EntitySchema<AccountTicketRow>({ name: 'AccountTicket', tableName: 'account_login_tickets', columns: {
  tokenHash: { type: 'char', length: 64, primary: true, name: 'token_hash' },
  credentialId: { type: 'char', length: 64, name: 'credential_id' },
  actorHash: { type: 'char', length: 64, nullable: true, name: 'actor_hash' },
  revision: { type: 'int' },
  device: { type: 'varchar', length: 120 },
  expiresAt: { type: 'datetime', precision: 3, name: 'expires_at' },
}, indices: [{ columns: ['expiresAt'] }] })
export const WechatAccountFlow = new EntitySchema<{ flowId: string, credentialId: string, revision: number }>({ name: 'WechatAccountFlow', tableName: 'wechat_account_flows', columns: { flowId: { type: 'char', length: 36, primary: true, name: 'flow_id' }, credentialId: { type: 'char', length: 64, name: 'credential_id' }, revision: { type: 'int' } } })
export const accountEntities = [LoginCredential, CredentialAccount, AccountGuard, AccountPreference, AccountTicket, WechatAccountFlow]
export const accountExtension = {
  id: '2026-12-03-shared-login-accounts',
  tables: [
    `CREATE TABLE login_credentials (
      id char(64) NOT NULL PRIMARY KEY, kind varchar(8) NOT NULL, scope varchar(64) NOT NULL,
      identifier_hash char(64) NOT NULL, cipher text NOT NULL, label varchar(100) NOT NULL,
      UNIQUE KEY credential_identifier(kind,scope,identifier_hash)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE credential_accounts (
      credential_id char(64) NOT NULL, user_id char(36) NOT NULL, kind varchar(8) NOT NULL, scope varchar(64) NOT NULL,
      PRIMARY KEY(credential_id,user_id), UNIQUE KEY account_credential(user_id,kind,scope)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE account_identity_guard (
      id int NOT NULL PRIMARY KEY, revision int NOT NULL DEFAULT 0
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE account_login_preferences (
      credential_id char(64) NOT NULL PRIMARY KEY, user_id char(36) NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE account_login_tickets (
      token_hash char(64) NOT NULL PRIMARY KEY, credential_id char(64) NOT NULL, actor_hash char(64) DEFAULT NULL,
      revision int NOT NULL, device varchar(120) NOT NULL, expires_at datetime(3) NOT NULL, KEY ticket_expiry(expires_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE wechat_account_flows (
      flow_id char(36) NOT NULL PRIMARY KEY, credential_id char(64) NOT NULL, revision int NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  ],
  statements: [
    { sql: 'INSERT IGNORE INTO account_identity_guard(id,revision) VALUES(1,0)' },
    { sql: 'INSERT INTO login_credentials(id,kind,scope,identifier_hash,cipher,label) SELECT SHA2(CONCAT(\'phone::\',phone_hash),256),\'phone\',\'\',phone_hash,phone_cipher,masked FROM phone_identities' },
    { sql: 'INSERT INTO credential_accounts(credential_id,user_id,kind,scope) SELECT SHA2(CONCAT(\'phone::\',phone_hash),256),user_id,\'phone\',\'\' FROM phone_identities' },
    { sql: 'INSERT INTO login_credentials(id,kind,scope,identifier_hash,cipher,label) SELECT SHA2(CONCAT(\'wechat:\',app_id,\':\',openid_hash),256),\'wechat\',app_id,openid_hash,openid_cipher,\'微信\' FROM wechat_identities' },
    { sql: 'INSERT INTO credential_accounts(credential_id,user_id,kind,scope) SELECT SHA2(CONCAT(\'wechat:\',app_id,\':\',openid_hash),256),user_id,\'wechat\',app_id FROM wechat_identities' },
  ],
}
