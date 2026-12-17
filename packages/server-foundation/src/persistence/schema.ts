import type { QueryRunner } from 'typeorm'

/** Application schemas stay in their own server packages; the host only composes them. */
export interface DatabaseSchema {
  id: string
  tables: readonly string[]
  /** Immutable, versioned extensions do not change the published baseline. */
  extensions?: readonly {
    id: string
    tables: readonly string[]
    /** Repeatable DDL executed outside the receipt transaction. The guard must return no rows. */
    alterations?: readonly { table: string, unsafeRows: string, sql: string }[]
    /** Transactional data changes recorded together with this extension's receipt. */
    statements?: readonly { sql: string, parameters?: (string | number)[] }[]
  }[]
  seed?: (db: QueryRunner) => Promise<void>
}
