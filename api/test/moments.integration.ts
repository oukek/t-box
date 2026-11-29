import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { momentsSchema, MomentsService } from '@t-box/moments-server'
import Fastify from 'fastify'
import mysql from 'mysql2/promise'
import { getConfig } from '../src/config.js'
import { createDataSource } from '../src/db/data-source.js'
import { extendDatabase } from '../src/db/extensions.js'
import { registerPlatform } from '../src/platform/routes.js'
import { PlatformService } from '../src/platform/service.js'
import { assertDisposableDatabase } from './fixtures.js'

const database = 't_box_test_moments_' + randomUUID().replaceAll('-', '')
assertDisposableDatabase(database)
const { database: _default, ...settings } = getConfig().mysql
const conn = await mysql.createConnection(settings)
await conn.query('CREATE DATABASE ?? CHARACTER SET utf8mb4', [database])
const source = createDataSource({ ...settings, database })
const http = Fastify()
try {
  await source.initialize()
  registerPlatform(http, new PlatformService(source))
  const runner = source.createQueryRunner()
  try {
    await runner.connect()
    assert.equal(await extendDatabase(runner, [momentsSchema]), 1)
  } finally {
    await runner.release()
  }
  const service = new MomentsService(source)
  const backend = service.backend()
  const context = {
    appId: 'moments',
    releaseId: 'moments-1.0.0',
    subject: 'a'.repeat(64),
    generation: 1,
  }
  const second = { ...context, subject: 'b'.repeat(64) }
  for (const actor of [context, second]) {
    await backend.lifecycle({
      ...actor,
      action: 'install',
      operationId: randomUUID(),
    })
  }
  const invoke = (
    method: string,
    args: unknown,
    actor = context,
    key = randomUUID(),
  ) => backend.invoke({ ...actor, method, arguments: args, invocationId: key })
  const id = randomUUID()
  const hidden = randomUUID()
  const storyId = randomUUID()
  const content = {
    kind: 'note',
    first: { date: '2026-11-28', text: '普通记录', photos: [] },
    later: [],
    person: '',
    place: '',
  }
  const item = { id, kind: 'note', locked: false, content }
  const key = randomUUID()
  assert.deepEqual(await invoke('save', { item, revision: 0 }, context, key), {
    revision: 1,
  })
  assert.deepEqual(await invoke('save', { item, revision: 0 }, context, key), {
    revision: 1,
  })
  await assert.rejects(invoke('save', { item, revision: 0 }))
  const sealed = {
    id: hidden,
    kind: 'note',
    locked: true,
    box: {
      salt: btoa('abcdefghijklmnop'),
      iv: btoa('abcdefghijkl'),
      cipher: btoa('test sealed payload'),
    },
  }
  await invoke('save', { item: sealed, revision: 0 })
  const story = {
    id: storyId,
    kind: 'story',
    locked: false,
    content: { kind: 'story', title: '我的故事', entries: [hidden, id] },
  }
  await invoke('save', { item: story, revision: 0 })

  await assert.rejects(
    invoke('share', { id: hidden, revision: 1 }),
  )
  await assert.rejects(
    invoke('share', { id, revision: 1 }, second),
  )
  const { code: token } = (await invoke('share', {
    id: storyId,
    revision: 1,
  })) as { code: string }
  assert.deepEqual(await service.readShare(token, 0), {
    title: '我的故事',
    count: 1,
    note: content,
  })
  const publicRead = (code: string) => http.inject({ method: 'POST', url: '/api/v1/moments/shared', payload: { code, index: 0 } })
  const publicPage = await publicRead(token)
  assert.equal(publicPage.statusCode, 200)
  assert.equal(publicPage.headers['cache-control'], 'no-store')
  assert.deepEqual(publicPage.json().data.note, content)
  await assert.rejects(service.readShare(token, 1))
  await invoke('revoke', { id: storyId }, second)
  assert.equal((await service.readShare(token, 0)).count, 1)
  await source.query('UPDATE moments_shares SET expires=? WHERE target=?', [new Date(0).toISOString(), storyId])
  assert.equal((await publicRead(token)).statusCode, 404)
  const { code: replacement } = (await invoke('share', {
    id: storyId,
    revision: 1,
  })) as { code: string }
  await assert.rejects(service.readShare(token, 0))
  await invoke('revoke', { id: storyId })
  await assert.rejects(service.readShare(replacement, 0))
  const { code: last } = (await invoke('share', {
    id: storyId,
    revision: 1,
  })) as { code: string }
  await invoke('save', { item: { ...sealed, id }, revision: 1 })
  await assert.rejects(service.readShare(last, 0))
  console.log(
    '片刻数据库验证通过：账户隔离、幂等写入、加密内容过滤、分享码替换和撤销、加密后旧码失效',
  )
} finally {
  await http.close()
  if (source.isInitialized) {
    await source.destroy()
  }
  await conn.query('DROP DATABASE ??', [database])
  await conn.end()
}
