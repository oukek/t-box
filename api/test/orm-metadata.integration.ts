import assert from 'node:assert/strict'
import { createDataSource } from '../src/db/data-source.js'
import { schemaTables } from '../src/db/initialize.js'
import { databaseSchemas } from '../src/db/schema/index.js'

// These extensions use table-name queries rather than EntitySchema repositories.
// Keep the list independent of the runtime registry so dropping an entity fails.
const queryOnlyTables = new Set([
  'apple_identities',
  'apple_login_challenges',
  'apple_grants',
  'apple_credential_grants',
  'application_sync_documents',
  'application_sync_usage',
  'application_task_claims',
  'application_transfer_runs',
  'application_processing',
  'application_processing_leases',
  'resource_library',
  'system_notification_cursors',
  'notification_devices',
  'notification_deliveries',
  'ledger_category_groups',
  'ledger_category_group_links',
])
const baseline = schemaTables(databaseSchemas)
const extensions = new Map<string, string>()
for (const extension of databaseSchemas.flatMap((schema) => schema.extensions ?? [])) {
  for (const sql of extension.tables) {
    const table = /^CREATE TABLE ([a-z_]+) \(/.exec(sql)?.[1]
    assert.ok(table && !baseline.has(table) && !extensions.has(table), `${extension.id}: missing or duplicate extension table`)
    extensions.set(table, sql)
  }
}
for (const table of queryOnlyTables) {
  assert.ok(extensions.has(table), `${table}: only declared extension tables may use table-name queries`)
}
const mappedExtensions = [...extensions.keys()].filter((table) => !queryOnlyTables.has(table))

const source = await createDataSource().initialize()
try {
  const tables: { name: string }[] = await source.query('SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()')
  assert.deepEqual(tables.map((row) => row.name).sort(), [...baseline.keys(), ...extensions.keys(), 'schema_initialization', 'schema_extensions'].sort(), 'database must contain exactly the declared tables and initialization records')
  assert.deepEqual(source.entityMetadatas.map((e) => e.tableName).sort(), [...baseline.keys(), ...mappedExtensions].sort(), 'every baseline and entity-backed extension table must have exactly one typed entity')
  const indexes: { table_name: string, index_name: string, non_unique: number, fields: string }[] = await source.query(`SELECT TABLE_NAME AS table_name,INDEX_NAME AS index_name,NON_UNIQUE AS non_unique,
    GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS fields FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA=DATABASE() GROUP BY TABLE_NAME,INDEX_NAME,NON_UNIQUE`)
  function checkIndex(table: string, name: string | undefined, fields: string, unique: boolean) {
    // TypeORM generates names for unnamed constraints. MySQL need only match the
    // ordered key and uniqueness in that case. Explicit names must match as well.
    assert.ok(indexes.some((index) => index.table_name === table && (!name || index.index_name === name) &&
      index.fields === fields && Number(index.non_unique) === Number(!unique)), `${table}.${name ?? '(unnamed)'}: expected ${unique ? 'unique ' : ''}index on (${fields})`)
  }
  // Extension DDL also declares performance indexes which TypeORM does not
  // manage. Check the named KEY and UNIQUE KEY declarations independently.
  for (const [table, sql] of extensions) {
    for (const [, unique, name, fields] of sql.matchAll(/,\s*(UNIQUE\s+)?KEY\s+(\w+)\s*\(([\w,\s]+)\)/gi)) {
      checkIndex(table, name, fields!.replaceAll(/\s/g, ''), !!unique)
    }
  }
  const columns = await source.query(`SELECT TABLE_NAME AS table_name,COLUMN_NAME AS column_name,
    DATA_TYPE AS data_type,COLUMN_TYPE AS column_type,IS_NULLABLE AS nullable,COLUMN_DEFAULT AS default_value,
    CHARACTER_MAXIMUM_LENGTH AS max_length,NUMERIC_PRECISION AS number_precision,NUMERIC_SCALE AS number_scale,
    DATETIME_PRECISION AS datetime_precision FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE()`)
  // MySQL serializes JSON expression literals with escaped quotes and an
  // explicit utf8mb4 introducer, e.g. json_array(_utf8mb4\'1k\').
  const normalizeDefault = (value: unknown) => String(value).toLowerCase().replace(/\\'/g, '\'').replace(/\b_utf8mb4(?=')/g, '').replace(/[()'\s]/g, '')
  for (const entity of source.entityMetadatas) {
    checkIndex(entity.tableName, 'PRIMARY', entity.primaryColumns.map((column) => column.databaseName).join(','), true)
    for (const index of [...entity.indices, ...entity.uniques]) {
      checkIndex(entity.tableName, index.givenName, index.columns.map((column) => column.databaseName).join(','), 'isUnique' in index ? index.isUnique : true)
    }
    const actual = columns.filter((column: any) => column.table_name === entity.tableName)
    assert.deepEqual(entity.columns.map((column) => column.databaseName).sort(), actual.map((column: any) => column.column_name).sort(), `${entity.tableName}: every database column needs an entity mapping`)
    for (const column of entity.columns) {
      const label = `${entity.tableName}.${column.databaseName}`
      const found = actual.find((value: any) => value.column_name === column.databaseName)
      assert.ok(found, `${label}: database column exists`)
      const type = source.driver.normalizeType(column)
      assert.equal(type, found.data_type, `${label}: SQL type`)
      assert.equal(column.isNullable, found.nullable === 'YES', `${label}: nullability`)
      if (column.length) {
        assert.equal(Number(column.length), Number(found.max_length), `${label}: text length`)
      }
      if (column.precision !== undefined) {
        assert.equal(column.precision, Number(type === 'datetime' || type === 'timestamp' ? found.datetime_precision : found.number_precision), `${label}: precision`)
      }
      if (column.scale !== undefined) {
        assert.equal(column.scale, Number(found.number_scale), `${label}: decimal scale`)
      }
      assert.equal(!!column.unsigned, /unsigned/i.test(found.column_type), `${label}: signedness`)
      if (column.enum) {
        assert.deepEqual(column.enum, [...found.column_type.matchAll(/'([^']+)'/g)].map((match: RegExpMatchArray) => match[1]), `${label}: enum values`)
      }
      // Undefined defaults delegate to MySQL. An explicit ORM default must match
      // the database, since QueryBuilder may include it in an INSERT itself.
      if (column.default !== undefined && column.default !== null) {
        let value = typeof column.default === 'function' ? column.default() : column.default
        if (typeof value === 'boolean') {
          value = value ? 1 : 0
        }
        const numeric = found.default_value !== null && found.default_value !== '' &&
          Number.isFinite(Number(found.default_value)) && Number(found.default_value) === Number(value)
        assert.ok(numeric || normalizeDefault(value) === normalizeDefault(found.default_value), `${label}: ORM default must match database (${String(value)} !== ${String(found.default_value)})`)
      }
    }
  }
  console.info(`ORM metadata passed: ${baseline.size} baseline and ${mappedExtensions.length} extension entities match database columns, types, lengths, signedness, precision, defaults, enums and indexes. ${queryOnlyTables.size} query-only tables verified.`)
} finally {
  await source.destroy()
}
