import type { DatabaseSchema } from '@t-box/server-foundation/persistence/schema'
import type { QueryRunner } from 'typeorm'
import { createHash } from 'node:crypto'
import { ErrorCode } from '../error-codes.js'

type Extension = NonNullable<DatabaseSchema['extensions']>[number]

async function assertSafeChange(runner: QueryRunner, id: string, change: NonNullable<Extension['alterations']>[number]) {
  if ((await runner.query(change.unsafeRows)).length) {
    throw ErrorCode.INTERNAL_DATABASE_BASELINE_MISMATCH(
      `数据库扩展 ${id} 无法安全转换 ${change.table} 的现有数据，请检查字段长度和标识冲突。`,
    )
  }
}

/** Runs under the initialization advisory lock; interrupted CREATEs can resume. */
export async function extendDatabase(runner: QueryRunner, schemas: readonly DatabaseSchema[], checkOnly = false) {
  const extensions = schemas.flatMap((schema) => schema.extensions ?? [])
  if (!extensions.length) {
    return 0
  }
  const names = new Set<string>((await runner.query('SHOW TABLES')).map((row: Record<string, string>) => Object.values(row)[0]!))
  const applied: { id: string, fingerprint: string }[] = names.has('schema_extensions')
    ? await runner.manager.createQueryBuilder().select(['id', 'fingerprint']).from('schema_extensions', 'extension').getRawMany()
    : []
  // MySQL auto-commits DDL. Check the entire history before applying even the
  // first pending extension, including startup paths that skip CLI --check.
  const pending: { extension: Extension, fingerprint: string }[] = []
  const ids = new Set<string>()
  for (const extension of extensions) {
    if (ids.has(extension.id)) {
      throw ErrorCode.INTERNAL_DATABASE_BASELINE_MISMATCH(`数据库扩展编号重复：${extension.id}`)
    }
    ids.add(extension.id)
    const fingerprint = createHash('sha256').update(JSON.stringify(extension)).digest('hex')
    const current = applied.find((entry) => entry.id === extension.id)
    if (current && current.fingerprint !== fingerprint) {
      throw ErrorCode.INTERNAL_DATABASE_BASELINE_MISMATCH(
        `数据库扩展 ${extension.id} 的定义与已执行版本不一致（数据库 ${current.fingerprint.slice(0, 12)}，代码 ${fingerprint.slice(0, 12)}）。请恢复原定义并新增升级脚本。`,
      )
    }
    if (current) {
      const missing = extension.tables.some((sql) => !names.has(/^CREATE TABLE ([a-z_]+) \(/.exec(sql)![1]!))
      if (missing) {
        throw ErrorCode.INTERNAL_DATABASE_SCHEMA_INCOMPLETE('已完成的数据库扩展缺少表，请从备份恢复。')
      }
      continue
    }
    pending.push({ extension, fingerprint })
  }
  for (const { extension } of pending) {
    for (const change of extension.alterations ?? []) {
      if (names.has(change.table)) {
        await assertSafeChange(runner, extension.id, change)
      }
    }
  }
  if (checkOnly || !pending.length) {
    return 0
  }
  if (!names.has('schema_extensions')) {
    await runner.query(`CREATE TABLE IF NOT EXISTS schema_extensions (
      id varchar(100) NOT NULL PRIMARY KEY,
      fingerprint char(64) NOT NULL,
      completed_at datetime(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3))
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`)
  }
  for (const { extension, fingerprint } of pending) {
    for (const change of extension.alterations ?? []) {
      // A preceding extension may have created or populated this table.
      await assertSafeChange(runner, extension.id, change)
      await runner.query(change.sql)
    }
    for (const sql of extension.tables) {
      // Older extension definitions omit the collation. Keep their stored fingerprint stable.
      const create = sql.replace(/DEFAULT CHARSET=utf8mb4$/, 'DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci')
      await runner.query(create.replace('CREATE TABLE ', 'CREATE TABLE IF NOT EXISTS '))
    }
    await runner.startTransaction()
    try {
      for (const statement of extension.statements ?? []) {
        await runner.query(statement.sql, statement.parameters)
      }
      await runner.manager.createQueryBuilder().insert().into('schema_extensions').values({ id: extension.id, fingerprint }).execute()
      await runner.commitTransaction()
    } catch (error) {
      await runner.rollbackTransaction()
      throw error
    }
  }
  return pending.length
}
