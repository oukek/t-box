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
  const index = await invoke('list', { preview: 'titles', page: 0 }) as { titles: { id: string }[], more: boolean, version: number }
  assert.equal(index.titles[0]?.id, item.id)
  assert.equal(index.more, false)
  assert.equal(JSON.stringify(index).includes('带帐篷'), false)
  const read = await invoke('list', { preview: 'read', id: item.id }) as { note: { blocks: { text: string }[] } }
  assert.equal(read.note.blocks[0]?.text, '带帐篷')
  await assert.rejects(invoke('list', { preview: 'titles', version: index.version - 1 }), { code: 'NOTES_CONFLICT' })
  await assert.rejects(invoke('list', { preview: 'titles', page: -1 }), { code: 'NOTES_INVALID' })
  const other = 'b'.repeat(64)
  await api.lifecycle({ ...install, operationId: randomUUID(), subject: other })
  assert.deepEqual((await invoke('list', {}, randomUUID(), other) as { rows: unknown[] }).rows, [])
  await assert.rejects(invoke('save', { item: { ...item, folder: randomUUID() }, revision: 2 }), { code: 'NOTES_INVALID' })
  assert.deepEqual(await invoke('list', { preview: 'read', id: item.id }, randomUUID(), other), { note: null })
  const purge = { id: item.id, revision: 2 }
  await assert.rejects(invoke('purge', purge), { code: 'NOTES_CONFLICT' })
  await invoke('save', { item: { ...item, deleted: true }, revision: 2 })
  await invoke('purge', { ...purge, revision: 3 }, randomUUID(), other)
  await assert.rejects(invoke('purge', purge), { code: 'NOTES_CONFLICT' })
  await invoke('save', { item, revision: 3 })
  await assert.rejects(invoke('purge', { ...purge, revision: 3 }), { code: 'NOTES_CONFLICT' })
  await invoke('save', { item: { ...item, deleted: true }, revision: 4 })
  const trashed = await invoke('list', {}) as { version: number }
  assert.deepEqual(await invoke('list', { preview: 'read', id: item.id }), { note: null })
  assert.deepEqual((await invoke('list', { preview: 'titles' }) as { titles: unknown[] }).titles, [])
  const deletionKey = randomUUID()
  const remove = () => invoke('purge', { id: item.id, revision: 5 }, deletionKey)
  assert.deepEqual(await remove(), await remove())
  const after = await invoke('list', {}) as { rows: unknown[], version: number }
  assert.deepEqual(after.rows, [])
  assert.equal(after.version, trashed.version + 1)
  await assert.rejects(invoke('save', { item, revision: 5 }), { code: 'NOTES_CONFLICT' })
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
