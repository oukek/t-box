import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createConnection } from 'mysql2/promise'
import { getConfig } from '../src/config.js'
import { createDataSource } from '../src/db/data-source.js'
import { identitySchema } from '../src/db/schema/identity.js'
import { resourcesSchema } from '../src/db/schema/resources.js'
import { deactivationExtension } from '../src/identity/deactivation-entities.js'
import { FileLibrary } from '../src/resources/library.js'
import { ResourceService } from '../src/resources/service.js'
import { LocalResourceStorage, ResourceStorageRegistry } from '../src/resources/storage.js'

const { database, ...options } = getConfig().mysql
if (!/^t_box_test_[a-z0-9_]+$/.test(database)) {
  throw new Error('Use a disposable test environment')
}
const root = await mkdtemp(join(tmpdir(), 'library-'))
const admin = await createConnection(options)
const name = 't_box_test_drive_' + randomUUID().replaceAll('-', '')
const source = createDataSource({ ...options, database: name })
await admin.query('CREATE DATABASE ' + name)
try {
  await source.initialize()
  for (const sql of [identitySchema.tables.find((sql) => sql.includes('CREATE TABLE app_users '))!, deactivationExtension.tables[0]!, ...resourcesSchema.tables, ...resourcesSchema.extensions![0]!.tables]) {
    await source.query(sql)
  }
  const storage = new ResourceStorageRegistry('local', [{ id: 'local', storage: new LocalResourceStorage(root) }, { id: 'private-local', storage: new LocalResourceStorage(join(root, 'private')) }], 'private-local')
  const resources = new ResourceService(source, root, storage)
  const library = new FileLibrary(resources)
  async function account(username: string) {
    const user = { id: randomUUID(), username, nickname: username, createdAt: new Date().toISOString() }
    await source.query('INSERT INTO app_users(id,username,nickname,password_hash) VALUES(?,?,?,?)', [user.id, username, username, 'test'])
    return { user, sessionHash: username }
  }
  const alice = await account('alice')
  const bob = await account('bob')
  const edit = (action: string, id?: string, extra = {}) => library.change(alice, { action, id, ...extra })
  const folder = await edit('mkdir', undefined, { name: '工作' })
  const inner = await edit('mkdir', undefined, { name: '草稿', parent: folder })
  const bytes = Buffer.from('private')
  const file = await resources.create(alice, 'doc.txt', bytes, 'uploaded', false, storage.privateId)
  await edit('move', file.id, { parent: inner })
  await assert.rejects(edit('move', folder, { parent: inner }))
  await assert.rejects(edit('copy', folder, { parent: inner }))
  await assert.rejects(library.change(bob, { action: 'copy', id: folder }))
  await assert.rejects(library.change(bob, { action: 'mkdir', parent: folder, name: 'cross' }))
  assert.deepEqual(await library.list(bob), [])
  await edit('favorite', file.id, { favorite: true })
  await edit('recent', file.id)
  const copy = await edit('copy', folder)
  const items = await library.list(alice)
  assert.equal(items.length, 6)
  assert.ok(items.find((row) => row.id === file.id && row.favorite && row.recent))
  const other = items.find((row) => row.file && row.id !== file.id)!
  assert.equal(other.parent, items.find((row) => row.parent === copy)?.id)
  assert.equal(other.favorite, false)
  assert.equal((await resources.get(alice, other.id)).path, undefined)
  await edit('trash', folder)
  await assert.rejects(edit('move', file.id))
  await assert.rejects(edit('copy', file.id))
  await resources.purgeDeleted()
  assert.deepEqual((await resources.bytes(alice, file.id)).bytes, bytes)
  await edit('restore', folder)
  await assert.rejects(edit('delete', folder))
  await edit('move', other.id, { parent: null })
  await edit('trash', folder)
  await edit('delete', folder)
  await assert.rejects(resources.get(alice, file.id))
  assert.deepEqual((await resources.bytes(alice, other.id)).bytes, bytes)
  assert.equal((await resources.quota(alice)).files, 1)
  const races = await Promise.allSettled([edit('mkdir', undefined, { name: '冲突' }), edit('mkdir', undefined, { name: '冲突' })])
  assert.equal(races.filter((row) => row.status === 'fulfilled').length, 1)
  await assert.rejects(library.upload(bob, 'cross.txt', bytes, inner))
  assert.equal((await resources.quota(bob)).files, 0)
  const upload = await library.upload(alice, 'new.txt', bytes, copy)
  assert.equal((await library.list(alice)).find((row) => row.id === upload.id)?.parent, copy)
  await edit('trash', copy)
  await assert.rejects(library.upload(alice, 'stale.txt', bytes, copy))
  await edit('mkdir', undefined, { name: '副本 工作' })
  await edit('restore', copy)
  assert.equal((await library.list(alice)).find((row) => row.id === copy)?.name, '副本 工作 (2)')
  console.log('Library integration passed')
} finally {
  if (source.isInitialized) {
    await source.destroy()
  }
  await admin.query('DROP DATABASE ' + name)
  await admin.end()
  await rm(root, { recursive: true, force: true })
}
