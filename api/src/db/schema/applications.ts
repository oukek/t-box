import type { DatabaseSchema } from '@t-box/server-foundation/persistence/schema'

export const applicationsSchema: DatabaseSchema = {
  id: 'applications',
  extensions: [{
    id: '2026-12-13.application-sync-documents',
    tables: [`CREATE TABLE application_sync_documents (
      user_id char(36) NOT NULL,
      app_id varchar(64) NOT NULL,
      db_name varchar(64) NOT NULL,
      collection_name varchar(64) NOT NULL,
      record_id varchar(128) NOT NULL,
      revision bigint unsigned NOT NULL,
      document mediumtext DEFAULT NULL,
      operation_id varchar(80) NOT NULL,
      fingerprint char(64) NOT NULL,
      PRIMARY KEY (user_id,app_id,db_name,collection_name,record_id),
      KEY sync_cursor (user_id,app_id,db_name,collection_name,revision)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`],
  }, {
    id: '2026-12-13.application-sync-binary-keys-and-usage',
    alterations: [{
      table: 'application_sync_documents',
      // VARCHAR limits characters, VARBINARY limits bytes. Also reject distinct
      // owners that would share a quota after changing the collation.
      unsafeRows: `SELECT 1 FROM application_sync_documents
        GROUP BY user_id COLLATE utf8mb4_unicode_ci, app_id COLLATE utf8mb4_unicode_ci
        HAVING MAX(OCTET_LENGTH(db_name)) > 64 OR MAX(OCTET_LENGTH(collection_name)) > 64
          OR MAX(OCTET_LENGTH(record_id)) > 128 OR COUNT(DISTINCT BINARY user_id, BINARY app_id) > 1
        LIMIT 1`,
      sql: `ALTER TABLE application_sync_documents
        CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
        MODIFY db_name varbinary(64) NOT NULL,
        MODIFY collection_name varbinary(64) NOT NULL,
        MODIFY record_id varbinary(128) NOT NULL`,
    }],
    tables: [`CREATE TABLE application_sync_usage (
      user_id char(36) NOT NULL,
      app_id varchar(64) NOT NULL,
      records int unsigned NOT NULL,
      payload_bytes bigint unsigned NOT NULL,
      PRIMARY KEY (user_id,app_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`],
    // Deleted documents retain a revision and count as records, with zero bytes.
    statements: [{
      sql: `INSERT INTO application_sync_usage (user_id,app_id,records,payload_bytes)
        SELECT user_id,app_id,COUNT(*),COALESCE(SUM(OCTET_LENGTH(document)),0)
        FROM application_sync_documents GROUP BY user_id,app_id`,
    }],
  }, {
    id: '2026-12-13.application-task-claims',
    tables: [`CREATE TABLE application_task_claims (
      user_id char(36) NOT NULL,
      app_id varchar(64) NOT NULL,
      generation bigint unsigned NOT NULL,
      operation_hash binary(32) NOT NULL,
      owner_hash binary(32) NOT NULL,
      created_at datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
      PRIMARY KEY (user_id,app_id,generation,operation_hash)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`],
  }, {
    id: '2026-12-13.application-transfer-leases',
    tables: [`CREATE TABLE application_transfer_runs (
      id char(36) NOT NULL PRIMARY KEY,
      user_id char(36) NOT NULL,
      app_id varchar(64) NOT NULL,
      generation bigint unsigned NOT NULL,
      operation_hash binary(32) NOT NULL,
      input_hash binary(32) NOT NULL,
      owner_hash binary(32) NOT NULL,
      kind varchar(12) NOT NULL,
      epoch int unsigned NOT NULL DEFAULT 1,
      expires_at datetime(3) NOT NULL,
      progress tinyint unsigned NOT NULL DEFAULT 0,
      status varchar(16) NOT NULL DEFAULT 'running',
      result_id char(36) DEFAULT NULL,
      updated_at datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
      UNIQUE KEY transfer_operation (user_id,app_id,generation,operation_hash),
      KEY transfer_feed (user_id,updated_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`],
  }, {
    id: '2026-12-13.application-processing',
    tables: [`CREATE TABLE application_processing (
      id char(36) NOT NULL PRIMARY KEY,
      user_id char(36) NOT NULL,
      app_id varchar(64) NOT NULL,
      generation bigint unsigned NOT NULL,
      release_id varchar(80) NOT NULL,
      name varchar(64) NOT NULL,
      input_hash binary(32) NOT NULL,
      operation_hash binary(32) NOT NULL,
      progress tinyint unsigned NOT NULL DEFAULT 0,
      status varchar(16) NOT NULL DEFAULT 'running',
      output json DEFAULT NULL,
      created_at datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
      UNIQUE KEY processing_operation (user_id,app_id,generation,operation_hash),
      KEY processing_recent (user_id,app_id,created_at),
      KEY processing_expiry (status,created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`],
  }, {
    id: '2026-12-15.application-processing-leases',
    tables: [`CREATE TABLE application_processing_leases (
      task_id char(36) NOT NULL PRIMARY KEY,
      lease_until datetime(3) NOT NULL,
      KEY processing_lease_expiry (lease_until)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`],
  }],
  tables: [
    `CREATE TABLE application_build_imports (
      app_id varchar(64) NOT NULL,
      version varchar(48) NOT NULL,
      release_id varchar(80) NOT NULL,
      bundle_sha256 char(64) NOT NULL,
      object_url varchar(1000) NOT NULL,
      source json NOT NULL,
      credential_id char(36) NOT NULL,
      created_at datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
      PRIMARY KEY (app_id,version),
      UNIQUE KEY release_id (release_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE application_file_grants (
      user_id char(36) NOT NULL,
      app_id varchar(64) NOT NULL,
      generation int NOT NULL,
      resource_id char(36) NOT NULL,
      created_at datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
      PRIMARY KEY (user_id,app_id,generation,resource_id),
      KEY app_file_resource (resource_id),
      CONSTRAINT app_file_resource FOREIGN KEY (resource_id) REFERENCES resources (id) ON DELETE CASCADE,
      CONSTRAINT app_file_user FOREIGN KEY (user_id) REFERENCES app_users (id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE application_import_credentials (
      id char(36) NOT NULL,
      token_hash char(64) NOT NULL,
      administrator_id char(36) NOT NULL,
      apps json NOT NULL,
      expires_at datetime(3) DEFAULT NULL,
      revoked_at datetime(3) DEFAULT NULL,
      created_at datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
      managed_key varchar(32) DEFAULT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY token_hash (token_hash),
      UNIQUE KEY managed_key (managed_key)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE application_installations (
      user_id char(36) NOT NULL,
      app_id varchar(64) NOT NULL,
      release_id varchar(80) NOT NULL,
      target_release_id varchar(80) DEFAULT NULL,
      generation int unsigned NOT NULL DEFAULT '1',
      status varchar(20) NOT NULL,
      grants json NOT NULL,
      operation_id char(36) DEFAULT NULL,
      updated_at datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      error varchar(300) DEFAULT NULL,
      retry_attempts int unsigned NOT NULL DEFAULT '0',
      retry_at datetime(3) DEFAULT NULL,
      PRIMARY KEY (user_id,app_id),
      CONSTRAINT app_install_user_fk FOREIGN KEY (user_id) REFERENCES app_users (id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE application_lifecycle_operations (
      id char(36) NOT NULL,
      user_id char(36) NOT NULL,
      app_id varchar(64) NOT NULL,
      request_key varchar(80) NOT NULL,
      request_hash char(64) NOT NULL,
      release_id varchar(80) NOT NULL,
      generation int unsigned NOT NULL,
      action varchar(16) NOT NULL,
      status varchar(20) NOT NULL DEFAULT 'queued',
      submitted tinyint NOT NULL DEFAULT '0',
      attempts int unsigned NOT NULL DEFAULT '0',
      lease_token char(36) DEFAULT NULL,
      lease_until datetime(3) DEFAULT NULL,
      next_attempt_at datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      receipt json DEFAULT NULL,
      error varchar(300) DEFAULT NULL,
      created_at datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      PRIMARY KEY (id),
      UNIQUE KEY app_operation_request (user_id,app_id,request_key),
      KEY app_operation_queue (status,next_attempt_at,lease_until),
      CONSTRAINT app_operation_user_fk FOREIGN KEY (user_id) REFERENCES app_users (id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE application_operations (
      user_id char(36) NOT NULL,
      app_id varchar(40) NOT NULL,
      operation_key char(64) NOT NULL,
      payload_hash char(64) NOT NULL,
      response json NOT NULL,
      created_at datetime(3) NOT NULL,
      PRIMARY KEY (user_id,app_id,operation_key),
      CONSTRAINT app_operation_owner_fk FOREIGN KEY (user_id) REFERENCES app_users (id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE application_publication_events (
      id char(36) NOT NULL,
      app_id varchar(64) NOT NULL,
      release_id varchar(80) NOT NULL,
      action varchar(24) NOT NULL,
      administrator_id char(36) NOT NULL,
      detail json NOT NULL,
      created_at datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      PRIMARY KEY (id),
      KEY app_publication_history (app_id,created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE application_registry (
      app_id varchar(64) NOT NULL,
      kind varchar(16) NOT NULL,
      created_at datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      PRIMARY KEY (app_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE application_releases (
      release_id varchar(80) NOT NULL,
      app_id varchar(64) NOT NULL,
      definition json NOT NULL,
      definition_hash char(64) NOT NULL,
      published tinyint NOT NULL DEFAULT '1',
      created_at datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      status varchar(16) NOT NULL DEFAULT 'draft',
      revision int unsigned NOT NULL DEFAULT '1',
      release_notes text,
      submitted_by char(36) DEFAULT NULL,
      submitted_at datetime(3) DEFAULT NULL,
      published_by char(36) DEFAULT NULL,
      published_at datetime(3) DEFAULT NULL,
      PRIMARY KEY (release_id),
      KEY application_catalog (app_id,published)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  ],
}
