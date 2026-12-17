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
  const sync = await fresh()
  const legacy = await createDataSource(sync.mysql).initialize()
  try {
    const original = '2026-12-13.application-sync-documents'
    const upgrade = '2026-12-13.application-sync-binary-keys-and-usage'
    const before = databaseSchemas.map((schema) => ({
      ...schema,
      extensions: schema.extensions?.filter((extension) => extension.id !== upgrade),
    }))
    // An extension from another module may be pending ahead of the failing
    // check. MySQL cannot roll its CREATE TABLE back after the fact.
    const probe = {
      id: 'test.pending-before-invalid-extension',
      tables: ['CREATE TABLE extension_safety_probe (id int PRIMARY KEY) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4'],
    }
    const withProbe = (...probes: typeof probe[]) => databaseSchemas.map((schema, i) => i === 0
      ? { ...schema, extensions: [...probes, ...(schema.extensions ?? [])] }
      : schema)
    const withPending = withProbe(probe)
    async function assertUnmodified() {
      assert.deepEqual(await legacy.query('SHOW TABLES LIKE \'extension_safety_probe\''), [])
      assert.deepEqual(await legacy.query('SELECT id FROM schema_extensions WHERE id=?', [probe.id]), [])
    }
    await initializeDatabase(legacy, before)
    await assert.rejects(initializeDatabase(legacy, withProbe(probe, probe)), /数据库扩展编号重复/)
    await assertUnmodified()
    const [receipt] = await legacy.query('SELECT fingerprint FROM schema_extensions WHERE id=?', [original])
    assert.equal(receipt.fingerprint, 'e62663216569e71d02380765a0dca58f6588b6f0eb27d84719e6681f7d60960d')
    const user = randomUUID()
    const content = JSON.stringify({ id: 'A', text: '保留草稿 📝' })
    const insert = (id: string, document: string | null, revision: number) => legacy.query(
      'INSERT INTO application_sync_documents VALUES (?,?,?,?,?,?,?,?,?)',
      [user, 'calculator', 'local', 'entries', id, revision, document, 'op-' + revision, '0'.repeat(64)],
    )
    await insert('A', content, 1)
    await insert('a', null, 2)
    // Character limits in the original version do not enforce byte limits.
    await insert('测'.repeat(50), null, 3)
    await assert.rejects(initializeDatabase(legacy, withPending, { checkOnly: true }), /无法安全转换/)
    await assert.rejects(initializeDatabase(legacy, withPending), /无法安全转换/)
    await assertUnmodified()
    await legacy.query('DELETE FROM application_sync_documents WHERE revision=3')
    await initializeDatabase(legacy, databaseSchemas, { checkOnly: true })
    assert.equal((await legacy.query('SHOW TABLES LIKE \'application_sync_usage\'')).length, 0)
    // Simulate a crash after the implicit DDL commit but before the receipt.
    const change = databaseSchemas.flatMap((schema) => schema.extensions ?? []).find((extension) => extension.id === upgrade)?.alterations?.[0]
    assert.ok(change)
    await legacy.query(change.sql)
    assert.equal((await initializeDatabase(legacy, databaseSchemas)).upgraded, 1)
    assert.equal((await initializeDatabase(legacy, databaseSchemas)).upgraded, 0)
    const records = await legacy.query('SELECT record_id,document FROM application_sync_documents ORDER BY revision')
    assert.deepEqual(records, [{ record_id: Buffer.from('A'), document: content }, { record_id: Buffer.from('a'), document: null }])
    assert.deepEqual(await legacy.query('SELECT records,payload_bytes FROM application_sync_usage'), [
      { records: 2, payload_bytes: String(Buffer.byteLength(content)) },
    ])
    await legacy.query('UPDATE schema_extensions SET fingerprint=REPEAT(\'0\',64) WHERE id=?', [original])
    await assert.rejects(initializeDatabase(legacy, withPending), /2026-12-13.application-sync-documents/)
    await assertUnmodified()
  } finally {
    await legacy.destroy()
  }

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
