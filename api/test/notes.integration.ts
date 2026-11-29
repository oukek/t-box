import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  manifest,

} from '@t-box/notes-contracts'
import { notesSchema, NotesService } from '@t-box/notes-server'
import mysql from 'mysql2/promise'
import { getConfig } from '../src/config.js'
import { createDataSource } from '../src/db/data-source.js'
import { extendDatabase } from '../src/db/extensions.js'
import { assertDisposableDatabase } from './fixtures.js'

const dbName = 't_box_test_notes_' + randomUUID().replaceAll('-', '')
assertDisposableDatabase(dbName)
const { database: _default, ...settings } = getConfig().mysql
const conn = await mysql.createConnection(settings)
await conn.query('CREATE DATABASE ?? CHARACTER SET utf8mb4', [dbName])
const source = createDataSource({ ...settings, database: dbName })
try {
  await source.initialize()
  const runner = source.createQueryRunner()
  try {
    await runner.connect()
    assert.equal(await extendDatabase(runner, [notesSchema]), 1)
    assert.equal(await extendDatabase(runner, [notesSchema]), 0)
  } finally {
    await runner.release()
  }
  const api = new NotesService(source).backend()
  const context = {
    appId: manifest.id,
    subject: 'a'.repeat(64),
    generation: 1,
    releaseId: 'notes-1',
  }
  const install = {
    ...context,
    action: 'install' as const,
    operationId: randomUUID(),
  }
  const receipt = await api.lifecycle(install)
  assert.deepEqual(await api.operation(install), receipt)
  const invoke = (
    method: string,
    args: unknown,
    actionId = randomUUID(),
    subject = context.subject,
  ) =>
    api.invoke({
      ...context,
      subject,
      method,
      arguments: args,
      invocationId: actionId,
    })
  const item = { id: randomUUID(), kind: 'note', title: '周末', folder: '', pinned: false, deleted: false, blocks: [{ id: randomUUID(), kind: 'check', checked: true, text: '带帐篷' }] }
  const key = randomUUID()
  const args = { item, revision: 0 }
  assert.deepEqual(await invoke('save', args, key), await invoke('save', args, key))
  const parallel = await Promise.allSettled(['甲', '乙'].map((title) => invoke('save', { item: { ...item, title }, revision: 1 })))
  assert.equal(parallel.filter((r) => r.status === 'fulfilled').length, 1)
  const original = await invoke('list', {}) as { rows: { item: typeof item }[] }
  assert.deepEqual(original.rows[0]?.item.blocks, item.blocks)
  const other = 'b'.repeat(64)
  await api.lifecycle({ ...install, operationId: randomUUID(), subject: other })
  assert.deepEqual((await invoke('list', {}, randomUUID(), other) as { rows: unknown[] }).rows, [])
  await assert.rejects(invoke('save', { item: { ...item, folder: randomUUID() }, revision: 2 }), { code: 'NOTES_INVALID' })
  await api.lifecycle({
    ...install,
    action: 'uninstall',
    operationId: randomUUID(),
  })
  await assert.rejects(invoke('list', {}), { code: 'NOTES_INSTALLATION' })
  console.log(
    'Notes MySQL checks passed: schema, account isolation, retries, concurrent editing, folder validation and uninstall fencing.',
  )
} finally {
  if (source.isInitialized) {
    await source.destroy()
  }
  await conn.query('DROP DATABASE ??', [dbName])
  await conn.end()
}
