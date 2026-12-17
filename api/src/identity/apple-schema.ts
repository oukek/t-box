export const appleExtension = {
  id: '2026-12-15.apple-login',
  tables: [`CREATE TABLE apple_identities (
    subject_hash char(64) NOT NULL PRIMARY KEY,
    user_id char(36) NOT NULL UNIQUE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`, `CREATE TABLE apple_login_challenges (
    proof_hash char(64) NOT NULL PRIMARY KEY,
    expires_at datetime(3) NOT NULL,
    KEY apple_expiry (expires_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`, `CREATE TABLE apple_grants (
    user_id char(36) NOT NULL,
    client_id varchar(255) NOT NULL,
    token_cipher text NOT NULL,
    revoke_pending tinyint NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id,client_id),
    KEY apple_pending (revoke_pending)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`],
}

// Keep the original extension immutable. Move existing subjects and encrypted
// grants together so signing in after an upgrade preserves the original user ID.
export const appleAccountsExtension = {
  id: '2026-12-17.apple-accounts',
  tables: [`CREATE TABLE apple_credential_grants (
    credential_id char(64) NOT NULL,
    client_id varchar(255) NOT NULL,
    token_cipher text NOT NULL,
    revoke_after datetime(3) DEFAULT NULL,
    PRIMARY KEY (credential_id,client_id),
    KEY apple_revoke_after (revoke_after)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`],
  statements: [
    { sql: `INSERT INTO login_credentials(id,kind,scope,identifier_hash,cipher,label)
      SELECT SHA2(CONCAT('apple::',subject_hash),256),'apple','',subject_hash,'','Apple' FROM apple_identities` },
    { sql: `INSERT INTO credential_accounts(credential_id,user_id,kind,scope)
      SELECT SHA2(CONCAT('apple::',subject_hash),256),user_id,'apple','' FROM apple_identities` },
    { sql: `INSERT INTO apple_credential_grants(credential_id,client_id,token_cipher)
      SELECT SHA2(CONCAT('apple::',i.subject_hash),256),g.client_id,g.token_cipher
      FROM apple_grants g JOIN apple_identities i ON i.user_id=g.user_id WHERE g.revoke_pending=0` },
    { sql: 'DELETE g FROM apple_grants g JOIN apple_identities i ON i.user_id=g.user_id WHERE g.revoke_pending=0' },
    { sql: 'DELETE FROM apple_identities' },
  ],
}
