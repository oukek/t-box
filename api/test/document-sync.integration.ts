import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createConnection } from 'mysql2/promise'
import { ApplicationPlatform } from '../src/application-platform/service.js'
import { getConfig } from '../src/config.js'
import { createDataSource } from '../src/db/data-source.js'
import { extendDatabase } from '../src/db/extensions.js'
import { applicationsSchema } from '../src/db/schema/applications.js'

const { database, ...options } = getConfig().mysql
if (!/^t_box_(?:ci|test_[a-z0-9_]+)$/.test(database)) {
  throw new Error('Use a disposable test environment')
}
const admin = await createConnection(options)
const name = 't_box_test_sync_' + randomUUID().replaceAll('-', '')
const source = createDataSource({ ...options, database: name })
await admin.query('CREATE DATABASE ' + name)
try {
  await source.initialize()
  const runner = source.createQueryRunner()
  try {
    await extendDatabase(runner, [{
      ...applicationsSchema,
      extensions: applicationsSchema.extensions!.filter((item) => item.id.includes('.application-sync-')),
    }])
  } finally {
    await runner.release()
  }
  await source.query('CREATE TABLE application_installations (user_id char(36),app_id varchar(64),release_id varchar(80),generation int,status varchar(20),grants JSON,PRIMARY KEY(user_id,app_id)) ENGINE=InnoDB')
  const service = new ApplicationPlatform(source, [])
  const users = [randomUUID(), randomUUID()]
  const user = users[0]!
  for (const id of users) {
    for (const app of ['calendar', 'time']) {
      await source.query('INSERT INTO application_installations VALUES(?,?,?,1,?,?)', [id, app, 'release', 'active', '["storage","storage.sync"]'])
    }
  }
  const batch = (id: string, appId: string) => ({ releaseId: 'release', generation: 1, database: 'notes', collection: 'items', subject: service.subject(id, appId) })
  const push = (base: number, value: string | null, key = randomUUID()) => service.sync(user, 'calendar', {
    ...batch(user, 'calendar'),
    mutation: { id: 'doc', base, document: value === null ? null : { id: 'doc', value } },
  }, key)
  const pull = (id: string, app: string) => service.sync(id, app, { ...batch(id, app), after: 0 }, undefined)
  const key = randomUUID()
  const initial = await push(0, 'start', key)
  assert.deepEqual(initial, { applied: true, version: 1 })
  assert.deepEqual(await push(0, 'start', key), initial)
  await assert.rejects(push(0, 'other', key), { code: 'INVALID_APP_INVOCATION' })
  const race = await Promise.all([push(1, 'first'), push(1, 'second')])
  assert.equal(race.filter((item) => item.applied).length, 1)
  assert.equal(race.find((item) => !item.applied)?.conflict?.version, 2)
  assert.deepEqual(await push(2, null), { applied: true, version: 3 })
  assert.deepEqual(await pull(user, 'calendar'), { changes: [{ id: 'doc', version: 3, document: null }], more: false })
  assert.deepEqual(await pull(users[1]!, 'calendar'), { changes: [], more: false })
  assert.deepEqual(await pull(user, 'time'), { changes: [], more: false })
  const separate = await service.sync(user, 'calendar', {
    ...batch(user, 'calendar'),
    mutation: { id: 'DOC', base: 0, document: { id: 'DOC' } },
  }, randomUUID())
  assert.equal(separate.applied, true)
  assert.deepEqual(await service.sync(user, 'calendar', { ...batch(user, 'calendar'), collection: 'Items', after: 0 }, undefined), { changes: [], more: false })
  assert.throws(() => service.sync(users[1]!, 'calendar', { ...batch(user, 'calendar'), after: 0 }, undefined), { code: 'APP_PERMISSION_DENIED' })
  await source.query('UPDATE application_installations SET grants=JSON_ARRAY(?)', ['storage'])
  await assert.rejects(push(3, 'revoked'), { code: 'APP_PERMISSION_REVOKED' })
  await assert.rejects(pull(user, 'calendar'), { code: 'APP_PERMISSION_REVOKED' })
  await source.query('UPDATE application_installations SET generation=2, grants=JSON_ARRAY(?,?)', ['storage', 'storage.sync'])
  await assert.rejects(push(3, 'stale'), { code: 'APP_RUNTIME_EXPIRED' })
  assert.equal((await source.query('SELECT COUNT(*) AS n FROM application_sync_documents'))[0].n, '2')
  console.log('Document sync transaction, replay, conflict, tombstone and permission checks passed')
} finally {
  if (source.isInitialized) {
    await source.destroy()
  }
  await admin.query('DROP DATABASE ' + name)
  await admin.end()
}
