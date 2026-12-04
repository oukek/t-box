import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { createConnection } from 'mysql2/promise'
import { createVault } from '../src/admin/crypto.js'
import { getConfig } from '../src/config.js'
import { createDatabase } from '../src/database.js'
import { createDataSource } from '../src/db/data-source.js'
import { initializeDatabase } from '../src/db/initialize.js'
import { databaseSchemas } from '../src/db/schema/index.js'
import { PhoneConfiguration } from '../src/identity/phone-configuration.js'

const config = getConfig()
if (!/^t_box_(?:ci|test_[a-z0-9_]+)$/.test(config.mysql.database)) {
  throw new Error('Use a disposable test database configuration')
}
const { database: _database, ...options } = config.mysql
const admin = await createConnection(options)
const names: string[] = []
const open: Array<{ close: () => Promise<void> }> = []
async function fresh() {
  const name = `t_box_test_startup_${randomUUID().replaceAll('-', '')}`
  await admin.query(`CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`)
  names.push(name)
  return { ...config, mysql: { ...config.mysql, database: name }, redis: undefined }
}
try {
  const old = await fresh()
  const source = await createDataSource(old.mysql).initialize()
  const userId = randomUUID()
  try {
    // Reproduce an existing recognized baseline that predates the SMS extensions.
    await initializeDatabase(source, databaseSchemas.map((schema) => ({ ...schema, extensions: [] })))
    await source.query('INSERT INTO app_users(id,username,nickname,password_hash) VALUES(?,?,?,?)', [userId, 'startup-fixture', '保留原用户', 'fixture-hash'])
  } finally {
    await source.destroy()
  }
  const [first, concurrent] = await Promise.all([createDatabase(old), createDatabase(old)])
  open.push(first, concurrent)
  assert.ok((first.initialization.upgraded ?? 0) + (concurrent.initialization.upgraded ?? 0) > 0)
  assert.equal([first, concurrent].filter((db) => db.initialization.upgraded === 0).length, 1)
  const phone = new PhoneConfiguration(first.source, createVault(randomBytes(32)))
  assert.equal((await phone.view()).enabled, false)
  const [original] = await first.source.query('SELECT id,nickname,password_hash FROM app_users WHERE id=?', [userId])
  assert.deepEqual(original, { id: userId, nickname: '保留原用户', password_hash: 'fixture-hash' })
  const [count] = await first.source.query('SELECT COUNT(*) AS n, COUNT(DISTINCT id) AS uniqueIds FROM schema_extensions')
  assert.equal(Number(count.n), databaseSchemas.flatMap((schema) => schema.extensions ?? []).length)
  assert.equal(Number(count.n), Number(count.uniqueIds))
  const again = await createDatabase(old)
  open.push(again)
  assert.equal(again.initialization.upgraded, 0)
  const empty = await createDatabase(await fresh())
  open.push(empty)
  assert.equal(empty.initialization.initialized, true)
  const unknown = await fresh()
  await admin.query(`CREATE TABLE \`${unknown.mysql.database}\`.private_data (id int PRIMARY KEY)`)
  await assert.rejects(createDatabase(unknown))
  const [tables] = await admin.query(`SHOW TABLES FROM \`${unknown.mysql.database}\``)
  assert.equal((tables as unknown[]).length, 1)
  console.info('Startup migrations: missing SMS tables upgraded, concurrent/repeated startup safe, existing records preserved, unknown database refused.')
} finally {
  for (const database of open) {
    await database.close()
  }
  for (const name of names) {
    await admin.query(`DROP DATABASE \`${name}\``)
  }
  await admin.end()
}
