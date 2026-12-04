import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createConnection } from 'mysql2/promise'
import { getConfig } from '../src/config.js'
import { createDataSource } from '../src/db/data-source.js'
import { initializeDatabase } from '../src/db/initialize.js'
import { databaseSchemas } from '../src/db/schema/index.js'
import { assertDisposableDatabase } from './fixtures.js'

const config = getConfig().mysql
assertDisposableDatabase(config.database)
const { database: _database, ...options } = config
const database = 't_box_test_boundaries_' + randomUUID().replaceAll('-', '')
const admin = await createConnection(options)
await admin.query(`CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`)
try {
  const source = await createDataSource({ ...config, database }).initialize()
  try {
    await initializeDatabase(source, databaseSchemas)
  } finally {
    await source.destroy()
  }
  for (const file of ['notifications.integration.ts', 'ledgers.integration.ts', 'a-resource-migration.integration.ts', 'shop-tools.integration.ts']) {
    const result = spawnSync(process.execPath, ['--import', 'tsx', `test/${file}`], { env: { ...process.env, MYSQL_DATABASE: database }, stdio: 'inherit', timeout: 180000 })
    assert.equal(result.error, undefined)
    assert.equal(result.status, 0, file)
  }
} finally {
  await admin.query(`DROP DATABASE \`${database}\``)
  await admin.end()
}
