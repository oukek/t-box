import type { DatabaseSchema } from '@t-box/server-foundation/persistence/schema'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createLedgerRows } from '@t-box/ledger-server/ledgers/create'
import { createConnection } from 'mysql2/promise'
import { getConfig } from '../src/config.js'
import { createDataSource } from '../src/db/data-source.js'
import {
  DATABASE_BASELINE,
  initializeDatabase,
  schemaTables,
} from '../src/db/initialize.js'
import { databaseSchemas } from '../src/db/schema/index.js'
import { IdentityService } from '../src/identity/service.js'

const config = getConfig().mysql
if (!/^t_box_(?:ci|test_[a-z0-9_]+)$/.test(config.database)) {
  throw new Error(
    'Set MYSQL_DATABASE=t_box_test_init (disposable test environment only)',
  )
}
const { database: _database, ...options } = config
const admin = await createConnection(options)
const created: string[] = []
const sources: ReturnType<typeof createDataSource>[] = []

async function freshDatabase() {
  const name = `t_box_test_init_${randomUUID().replaceAll('-', '')}`
  // Reproduces the failing CI default: application tables must not inherit it.
  await admin.query(
    `CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`,
  )
  created.push(name)
  const source = await createDataSource({
    ...config,
    database: name,
  }).initialize()
  sources.push(source)
  return source
}
async function scalar(
  source: ReturnType<typeof createDataSource>,
  sql: string,
) {
  const [row] = await source.query(sql)
  return Object.values(row)[0]
}

try {
  const fresh = await freshDatabase()
  await initializeDatabase(fresh, databaseSchemas, { checkOnly: true })
  assert.equal((await fresh.query('SHOW TABLES')).length, 0)
  const result = await initializeDatabase(fresh, databaseSchemas)
  assert.equal(result.initialized, true)
  assert.equal(result.baseline, DATABASE_BASELINE)
  const expected = [
    ...schemaTables(databaseSchemas).keys(),
    ...databaseSchemas.flatMap((schema) => (schema.extensions ?? []).flatMap((extension) => extension.tables.map((sql) => /^CREATE TABLE ([a-z_]+) \(/.exec(sql)![1]!))),
    'schema_extensions',
    'schema_initialization',
  ].sort()
  assert.equal(result.tables, schemaTables(databaseSchemas).size)
  assert.equal(result.upgraded, databaseSchemas.flatMap((schema) => schema.extensions ?? []).length)
  assert.deepEqual(
    (await fresh.query('SHOW TABLES'))
      .map((row: Record<string, string>) => Object.values(row)[0])
      .sort(),
    expected,
  )
  const collations =
    await fresh.query(`SELECT TABLE_NAME FROM information_schema.TABLES
    WHERE TABLE_SCHEMA=DATABASE() AND TABLE_COLLATION<>'utf8mb4_unicode_ci'`)
  assert.deepEqual(collations, [])
  const characterColumns =
    await fresh.query(`SELECT TABLE_NAME,COLUMN_NAME FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA=DATABASE() AND COLLATION_NAME IS NOT NULL AND COLLATION_NAME<>'utf8mb4_unicode_ci'`)
  assert.deepEqual(characterColumns, [])
  for (const name of ['ledgers', 'bills', 'app_users', 'admin_users']) {
    assert.equal(Number(await scalar(fresh, `SELECT COUNT(*) FROM ${name}`)), 0)
  }
  assert.equal(
    Number(await scalar(fresh, 'SELECT COUNT(*) FROM ledger_category_presets')),
    58,
  )
  assert.equal(Number(await scalar(fresh, 'SELECT COUNT(DISTINCT icon) FROM ledger_category_presets')), 54)
  const addedLabels = ['水果', '充值', '充会员', '房贷', '贷款']
  assert.deepEqual(
    (await fresh.query(
      'SELECT label FROM ledger_category_presets WHERE type=\'expense\' AND sort_order>=53 ORDER BY sort_order',
    )).map((row: { label: string }) => row.label),
    addedLabels,
  )
  assert.equal(Number(await scalar(fresh, 'SELECT COUNT(*) FROM ledger_category_presets WHERE label=\'医疗\' AND type=\'expense\'')), 1)
  assert.equal(Number(await scalar(fresh, 'SELECT COUNT(*) FROM ledger_category_groups')), 13)
  assert.equal(Number(await scalar(fresh, 'SELECT COUNT(*) FROM ledger_category_group_links WHERE scope=\'preset\'')), 58)
  assert.equal(Number(await scalar(fresh, 'SELECT COUNT(*) FROM ai_models')), 0)
  const [{ published }] = await fresh.query(
    'SELECT published FROM calendar_holiday_years WHERE region=\'CN\' AND year=2026',
  )
  assert.equal(
    (typeof published === 'string' ? JSON.parse(published) : published).year,
    2026,
  )

  // Existing application code can register a user and create FK-linked book categories.
  const identity = new IdentityService(fresh, (db, userId) =>
    createLedgerRows(db, userId, { name: '初始化回归账本', template: 'daily' }), 'internal')
  await identity.register(
    { username: 'init_fixture', password: 'test123' },
    'init-fixture',
  )
  assert.equal(
    Number(await scalar(fresh, 'SELECT COUNT(*) FROM bill_categories')),
    58,
  )
  await fresh.query(
    'UPDATE ledger_category_presets SET label=\'自定义系统分类\' WHERE type=\'expense\' AND label=\'餐饮\'',
  )
  await fresh.query(
    'UPDATE ai_quota_products SET draft=JSON_SET(draft,\'$.description\',\'fixture-preserved\')',
  )
  const [settingsBefore] = await fresh.query(
    'SELECT id,draft FROM ai_quota_products ORDER BY id',
  )
  const repeated = await initializeDatabase(fresh, databaseSchemas)
  assert.equal(repeated.initialized, false)
  assert.equal(repeated.upgraded, 0)
  assert.equal(
    await scalar(
      fresh,
      'SELECT label FROM ledger_category_presets WHERE label=\'自定义系统分类\'',
    ),
    '自定义系统分类',
  )
  assert.deepEqual(
    (
      await fresh.query('SELECT id,draft FROM ai_quota_products ORDER BY id')
    )[0],
    settingsBefore,
  )
  assert.equal(Number(await scalar(fresh, 'SELECT COUNT(*) FROM app_users')), 1)

  // Upgrade an existing book that already has a user-created category with a new label.
  const upgrade = await freshDatabase()
  await initializeDatabase(upgrade, databaseSchemas.map((schema) =>
    schema.id === 'ledger' ? { ...schema, extensions: [] } : schema,
  ))
  const oldIdentity = new IdentityService(upgrade, (db, userId) =>
    createLedgerRows(db, userId, { name: '已有账本', template: 'daily' }), 'internal')
  await oldIdentity.register({ username: 'older_book', password: 'test123' }, 'upgrade')
  const customId = randomUUID()
  const fruitId = randomUUID()
  await upgrade.query(
    `INSERT INTO bill_categories(id,ledger_id,type,label,icon,is_default)
     SELECT ?,id,'expense','买菜','food',0 FROM ledgers`,
    [customId],
  )
  await upgrade.query(
    `INSERT INTO bill_categories(id,ledger_id,type,label,icon,is_default,active,pinned,sort_order)
     SELECT ?,id,'expense','水果','other',0,0,1,77 FROM ledgers`,
    [fruitId],
  )
  const medicalBefore = await upgrade.query('SELECT * FROM bill_categories WHERE label=\'医疗\'')
  await initializeDatabase(upgrade, databaseSchemas)
  for (const [type, count] of [['income', 23], ['expense', 35]]) {
    const [row] = await upgrade.query('SELECT COUNT(*) AS n FROM bill_categories WHERE type=?', [type])
    assert.equal(Number(row.n), count)
  }
  assert.equal(await scalar(upgrade, 'SELECT id FROM bill_categories WHERE label=\'买菜\''), customId)
  assert.equal(await scalar(upgrade, 'SELECT icon FROM bill_categories WHERE label=\'咖啡茶饮\''), 'coffee')
  assert.equal(await scalar(upgrade, 'SELECT icon FROM bill_categories WHERE label=\'买菜\''), 'food')
  assert.deepEqual(await upgrade.query('SELECT * FROM bill_categories WHERE label=\'医疗\''), medicalBefore)
  const [fruit] = await upgrade.query('SELECT id,icon,is_default,active,pinned,sort_order,preset_id FROM bill_categories WHERE label=\'水果\'')
  assert.deepEqual(fruit, { id: fruitId, icon: 'other', is_default: 0, active: 0, pinned: 1, sort_order: 77, preset_id: null })
  const addedCategoriesBefore = await upgrade.query(
    'SELECT id,label,preset_id FROM bill_categories WHERE label IN (\'水果\',\'充值\',\'充会员\',\'房贷\',\'贷款\') ORDER BY label',
  )
  assert.equal(addedCategoriesBefore.length, 5)
  assert.equal((await initializeDatabase(upgrade, databaseSchemas)).upgraded, 0)
  assert.deepEqual(
    await upgrade.query('SELECT id,label,preset_id FROM bill_categories WHERE label IN (\'水果\',\'充值\',\'充会员\',\'房贷\',\'贷款\') ORDER BY label'),
    addedCategoriesBefore,
    'repeated startup must not duplicate or replace categories',
  )

  // An interrupted seed transaction leaves DDL resumable and no partial defaults.
  const interrupted = await freshDatabase()
  const failing: DatabaseSchema[] = databaseSchemas.map((schema) =>
    schema.id !== 'ledger'
      ? schema
      : {
          ...schema,
          async seed(db) {
            await schema.seed!(db)
            throw new Error('fixture initialization interrupted')
          },
        },
  )
  await assert.rejects(
    initializeDatabase(interrupted, failing),
    /fixture initialization interrupted/,
  )
  assert.equal(
    await scalar(interrupted, 'SELECT state FROM schema_initialization'),
    'initializing',
  )
  assert.equal(
    Number(await scalar(interrupted, 'SELECT COUNT(*) FROM ai_settings')),
    0,
  )
  assert.equal(
    Number(
      await scalar(interrupted, 'SELECT COUNT(*) FROM ledger_category_presets'),
    ),
    0,
  )
  const resumed = await initializeDatabase(interrupted, databaseSchemas)
  assert.equal(resumed.initialized, true)
  assert.equal(
    Number(
      await scalar(interrupted, 'SELECT COUNT(*) FROM ledger_category_presets'),
    ),
    58,
  )

  // A failed legacy migration must never be mistaken for a new baseline.
  const legacy = await freshDatabase()
  await legacy.query('CREATE TABLE bills(id INT PRIMARY KEY,note VARCHAR(40))')
  await legacy.query('INSERT INTO bills VALUES(1,\'保留原始数据\')')
  await assert.rejects(initializeDatabase(legacy, databaseSchemas), /已有旧表/)
  await assert.rejects(
    initializeDatabase(legacy, databaseSchemas, { checkOnly: true }),
    /已有旧表/,
  )
  assert.equal(
    await scalar(legacy, 'SELECT note FROM bills WHERE id=1'),
    '保留原始数据',
  )
  assert.equal((await legacy.query('SHOW TABLES')).length, 1)

  // Initializers serialize per database, including two independent connections.
  const concurrent = await freshDatabase()
  const peer = await createDataSource({
    ...config,
    database: created.at(-1)!,
  }).initialize()
  sources.push(peer)
  const results = await Promise.all([
    initializeDatabase(concurrent, databaseSchemas),
    initializeDatabase(peer, databaseSchemas),
  ])
  assert.deepEqual(results.map((r) => r.initialized).sort(), [false, true])
  assert.equal(
    Number(
      await scalar(concurrent, 'SELECT COUNT(*) FROM ledger_category_presets'),
    ),
    58,
  )
  await concurrent.query(
    'UPDATE schema_initialization SET fingerprint=REPEAT(\'0\',64)',
  )
  await assert.rejects(
    initializeDatabase(concurrent, databaseSchemas),
    /版本与当前代码不一致/,
  )
  console.info(
    'Database init passed: MySQL 8 defaults, all tables/FKs/seeds, user book creation, repeat safety, interruption recovery, legacy data protection, concurrent initialization and baseline fencing.',
  )
} finally {
  for (const source of sources) {
    await source.destroy()
  }
  try {
    for (const name of created) {
      await admin.query(`DROP DATABASE \`${name}\``)
    }
  } finally {
    await admin.end()
  }
}
