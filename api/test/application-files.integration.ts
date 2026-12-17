import type { AppRelease } from '@t-box/app-contracts'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { createApp } from '../src/app.js'
import { ApplicationPlatform } from '../src/application-platform/service.js'
import { createDataSource } from '../src/db/data-source.js'
import { PlatformService } from '../src/platform/service.js'
import { cleanupUsers } from './fixtures.js'

const source = await createDataSource().initialize()
const platform = new PlatformService(source)
const users: string[] = []
const ids = [0, 1].map(() => `files-${randomUUID().slice(0, 8)}`)
const releases: AppRelease[] = ids.map((id) => ({
  appId: id,
  releaseId: `${id}-1`,
  manifest: { id, name: '文件测试', description: 'fixture', version: '1.0.0', icon: 'apps', color: 'blue', skillIds: [] },
  protocol: 1,
  kind: 'user',
  platforms: ['web', 'android', 'ios'],
  runtime: { type: 'web', entryUrl: 'https://files.example.test/', integrity: 'sha256-' + 'a'.repeat(64) },
  backend: { type: 'none', binding: '' },
  permissions: ['files'],
  clientTools: [],
  defaultInstalled: false,
}))
const catalog = new ApplicationPlatform(source, releases)
Object.assign(platform, { applications: catalog })
const app = createApp({ platform, bills: {} as any, health: async () => ({ mysql: 'up', redis: 'disabled' }) })
try {
  const sessions = []
  for (let i = 0; i < 2; i++) {
    const session = await platform.identity.register({ username: `files_${randomUUID().replaceAll('-', '')}`, password: 'test123', nickname: '文件测试' }, 'application-files-fixture')
    sessions.push(session)
    users.push(session.user.id)
  }
  await catalog.initialize()
  const [a, b] = sessions
  assert.ok(a && b)
  const [release] = releases
  const bytes = Buffer.from([0, 1, 2, 253, 254, 255])
  const path = `/api/v1/applications/${release!.appId}/files`
  const upload = (token = '') => app.inject({ method: 'POST', url: path, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent('测试.bin') }, payload: bytes })
  assert.equal((await upload()).statusCode, 401)
  assert.equal((await upload(a.token)).statusCode, 403)
  for (const owner of sessions) {
    for (const item of releases) {
      await catalog.change(owner.user.id, item.appId, 'install', item.releaseId, randomUUID(), ['files'])
    }
  }
  const devices = [a, ...await Promise.all(['mac', 'iphone', 'ipad'].map((label) =>
    platform.identity.login({ username: a.user.username, password: 'test123' }, label, label)))]
  const claim = async (token: string, owner: string, target = releases[0]!, version = 1, kind = 'download', client = 'web') => {
    const result = await app.inject({
      method: 'POST',
      url: `/api/v1/applications/${target.appId}/task-claims`,
      headers: { authorization: `Bearer ${token}` },
      payload: { operationId: 'invoice:123', kind, owner, releaseId: target.releaseId, generation: version, platform: client },
    })
    assert.equal(result.statusCode, 200, result.body)
    return result.json().data.acquired as boolean
  }
  const contenders = devices.map(() => randomUUID())
  const winners = await Promise.all(devices.map((device, i) =>
    claim(device.token, contenders[i]!, release, 1, 'download', i > 1 ? 'ios' : 'web')))
  assert.equal(winners.filter(Boolean).length, 1)
  assert.equal(await claim(a.token, contenders[winners.indexOf(true)]!), true)
  assert.equal(await claim(a.token, randomUUID()), false)
  assert.equal(await claim(b.token, randomUUID()), true)
  assert.equal(await claim(a.token, randomUUID(), releases[1]), true)
  const uploaded = await upload(a.token)
  assert.equal(uploaded.statusCode, 201, uploaded.body)
  const file = uploaded.json().data
  assert.equal(file.name, '测试.bin')
  assert.equal(file.mimeType, 'application/octet-stream')
  async function read(appId: string, token: string, id = file.id) {
    return app.inject({ method: 'GET', url: `/api/v1/applications/${appId}/files/${id}`, headers: { authorization: `Bearer ${token}` } })
  }
  const allowed = await read(release!.appId, a.token)
  assert.equal(allowed.statusCode, 200, allowed.body)
  assert.deepEqual(Buffer.from(allowed.json().data.base64, 'base64'), bytes)
  assert.equal(allowed.headers['cache-control'], 'private, no-store')
  assert.equal(allowed.body.includes(a.token), false)
  assert.equal((await read(ids[1]!, a.token)).statusCode, 404, 'Another app cannot read the account file by guessing its ID')
  assert.equal((await read(ids[0]!, b.token)).statusCode, 404, 'Another account cannot reuse file grants')
  const actor = await platform.identity.authenticate(a.token)
  const unshared = await platform.resources.create(actor, 'host-only.txt', Buffer.from('private host fixture'))
  assert.equal((await read(ids[0]!, a.token, unshared.id)).statusCode, 404, 'Host uploads do not implicitly authorize apps')
  const before = (await catalog.assertActive(a.user.id, release!.appId)).installation.generation
  await catalog.change(a.user.id, release!.appId, 'uninstall', release!.releaseId, randomUUID(), [])
  assert.equal((await read(ids[0]!, a.token)).statusCode, 403)
  await catalog.change(a.user.id, release!.appId, 'install', release!.releaseId, randomUUID(), ['files'])
  assert.ok((await catalog.assertActive(a.user.id, release!.appId)).installation.generation > before)
  assert.equal((await read(ids[0]!, a.token)).statusCode, 404, 'Reinstallation requires a fresh file grant')
  const grants = (appId: string, token: string) => app.inject({
    method: 'GET',
    url: `/api/v1/host/file-grants/${appId}`,
    headers: { authorization: `Bearer ${token}` },
  })
  await assert.rejects(catalog.claimTask(a.user.id, release!.appId, {
    operationId: 'invoice:123',
    kind: 'download',
    owner: randomUUID(),
    releaseId: release!.releaseId,
    generation: before,
    platform: 'web',
  }), { code: 'APP_RUNTIME_EXPIRED' })
  const list = await grants(ids[0]!, a.token)
  assert.equal(list.statusCode, 200, list.body)
  const { generation, items } = list.json().data
  assert.equal(await claim(a.token, randomUUID(), release, generation), true)
  assert.deepEqual(items.map((item: { id: string }) => item.id), [file.id])
  assert.deepEqual((await grants(ids[0]!, b.token)).json().data.items, [])
  assert.deepEqual((await grants(ids[1]!, a.token)).json().data.items, [])
  const restore = (appId: string, token: string, id: string, version: number) => app.inject({
    method: 'POST',
    url: `/api/v1/host/file-grants/${appId}/${id}`,
    headers: { authorization: `Bearer ${token}` },
    payload: { generation: version },
  })
  assert.equal((await restore(ids[0]!, a.token, file.id, before)).json().error.code, 'APP_RUNTIME_EXPIRED')
  assert.equal((await restore(ids[0]!, b.token, file.id, 1)).statusCode, 404)
  assert.equal((await restore(ids[1]!, a.token, file.id, 1)).statusCode, 404)
  assert.equal((await restore(ids[0]!, a.token, unshared.id, generation)).statusCode, 404)
  const restored = await Promise.all([1, 2].map(() => restore(ids[0]!, a.token, file.id, generation)))
  assert.deepEqual(restored.map((response) => response.statusCode), [204, 204])
  assert.deepEqual((await grants(ids[0]!, a.token)).json().data.items, [])
  assert.deepEqual(Buffer.from((await read(ids[0]!, a.token)).json().data.base64, 'base64'), bytes)
  assert.equal((await read(ids[1]!, a.token)).statusCode, 404)
  const ctx = await catalog.context(a.user.id, release!.appId, 'ios')
  assert.ok(ctx.capabilities.includes('files.pick'))
  assert.ok(ctx.capabilities.includes('files.read'))
  const payload = Buffer.alloc(512 * 1024 + 7, 57)
  const hash = createHash('sha256').update(payload).digest('hex')
  const key = randomUUID()
  const chunk = (method: 'GET' | 'POST' | 'DELETE', start = 0, token = a.token, appId = ids[0]!, version = generation, data?: Buffer) => app.inject({
    method,
    url: `/api/v1/applications/${appId}/file-uploads/${key}?generation=${version}&size=${payload.length}&digest=${hash}&offset=${start}`,
    headers: {
      'authorization': `Bearer ${token}`,
      'x-file-name': 'parts.bin',
      ...(method === 'POST' ? { 'content-type': 'application/octet-stream' } : {}),
    },
    payload: method === 'POST' ? data ?? payload.subarray(start, start + 512 * 1024) : undefined,
  })
  const first = await chunk('POST')
  assert.equal(first.statusCode, 200, first.body)
  const offset = first.json().data.offset
  assert.equal(offset, 512 * 1024)
  assert.equal((await chunk('POST')).json().data.offset, offset)
  assert.equal((await chunk('GET', 0, b.token, ids[0], 1)).json().data.offset, 0)
  assert.equal((await chunk('GET', 0, a.token, ids[1], 1)).json().data.offset, 0)
  assert.equal((await chunk('GET', 0, a.token, ids[0], before)).json().error.code, 'APP_RUNTIME_EXPIRED')
  assert.equal((await chunk('DELETE')).statusCode, 204)
  assert.equal((await chunk('GET')).json().data.offset, 0)
  await chunk('POST')
  assert.equal((await chunk('POST', offset, a.token, ids[0], generation, Buffer.alloc(7))).statusCode, 400)
  assert.equal((await chunk('GET')).json().data.offset, 0)
  await chunk('POST')
  const [one, two] = await Promise.all([chunk('POST', offset), chunk('POST', offset)])
  assert.equal(one.statusCode, 200, one.body)
  assert.equal(two.statusCode, 200, two.body)
  const resultId = one.json().data.file.id
  assert.equal(two.json().data.file.id, resultId)
  assert.equal((await chunk('GET')).json().data.file.id, resultId)
  assert.deepEqual(Buffer.from((await read(ids[0]!, a.token, resultId)).json().data.base64, 'base64'), payload)
  assert.equal((await read(ids[1]!, a.token, resultId)).statusCode, 404)
  const transfer = { size: payload.length, digest: hash, name: 'parts.bin' }
  const join = async (index: number, details: object = transfer, operationId = 'shared-file', kind = 'upload') => {
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/applications/${ids[0]}/task-claims/transfer`,
      headers: { authorization: `Bearer ${devices[index]!.token}` },
      payload: { operationId, kind, owner: contenders[index], releaseId: release!.releaseId, generation, platform: 'web', transfer: details },
    })
    return response.json()
  }
  assert.equal((await join(0, transfer, 'invoice:123')).data.status, 'legacy')
  const initial = (await join(0)).data
  assert.equal(initial.epoch, 1)
  assert.equal((await join(1)).data.acquired, false)
  assert.equal((await join(1, { ...transfer, name: 'other.bin' })).error.code, 'INVALID_ARGUMENTS')
  const send = (i: number, epoch: number, start: number) => app.inject({
    method: 'POST',
    url: `/api/v1/applications/${ids[0]}/file-uploads/${initial.id}?generation=${generation}&size=${payload.length}&digest=${hash}&offset=${start}`,
    headers: { 'authorization': `Bearer ${devices[i]!.token}`, 'x-task-lease': `${initial.id}:${epoch}:${contenders[i]}`, 'content-type': 'application/octet-stream', 'x-file-name': 'parts.bin' },
    payload: payload.subarray(start, start + 512 * 1024),
  })
  assert.equal((await send(0, 1, 0)).json().data.offset, offset)
  assert.equal((await join(0, { ...transfer, action: 'heartbeat', epoch: 1 })).data.epoch, 1)
  assert.equal((await join(1)).data.progress, 99)
  assert.deepEqual(await catalog.transfers.list(b.user.id), [])
  assert.equal((await catalog.transfers.list(a.user.id))[0].id, initial.id)
  await source.createQueryBuilder().update('application_transfer_runs').set({ expires_at: () => 'UTC_TIMESTAMP(3)' }).where({ id: initial.id }).execute()
  const candidates = await Promise.all([1, 2, 3].map((i) => join(i)))
  const winner = 1 + candidates.findIndex((r) => r.data.acquired)
  assert.equal(candidates.filter((r) => r.data.acquired).length, 1)
  assert.equal((await join(0)).data.acquired, false)
  assert.equal((await join(0, { ...transfer, action: 'cancel', epoch: 1 })).error.code, 'APP_RUNTIME_EXPIRED')
  assert.equal((await send(0, 1, offset)).json().error.code, 'APP_RUNTIME_EXPIRED')
  const committed = await send(winner, 2, offset)
  assert.equal(committed.statusCode, 200, committed.body)
  const id = committed.json().data.file.id
  const recovered = (await join(0)).data
  assert.equal(recovered.resultId, id)
  assert.equal(recovered.file.size, payload.length)
  assert.equal(recovered.file.name, 'parts.bin')
  assert.equal(recovered.file.id, id)
  assert.equal((await send(winner, 2, offset)).json().error.code, 'APP_RUNTIME_EXPIRED')
  assert.equal((await source.query('SELECT COUNT(*) AS n FROM system_notifications WHERE source_key=?', ['transfer:' + initial.id]))[0].n, '1')
  const download = (await join(1, { fileId: id }, 'copy-file', 'download')).data
  const copy = await app.inject({ method: 'GET', url: path + '/' + id + '?offset=0', headers: { 'authorization': `Bearer ${a.token}`, 'x-task-lease': `${download.id}:1:${contenders[1]}` } })
  assert.equal(copy.statusCode, 200, copy.body.slice(0, 100))
  assert.equal((await join(1, { fileId: id, epoch: 1, action: 'complete' }, 'copy-file', 'download')).data.status, 'completed')
  assert.equal((await join(3, { fileId: id }, 'copy-file', 'download')).data.acquired, false)
  const cancel = (await join(0, transfer, 'stop-file')).data
  assert.equal((await join(0, { ...transfer, epoch: cancel.epoch, action: 'cancel' }, 'stop-file')).data.status, 'cancelled')
  assert.equal((await join(1, transfer, 'stop-file')).data.status, 'cancelled')
  console.log('Application files integration passed: explicit installation grants, arbitrary file types, account/app isolation, private content and reinstall revocation')
} finally {
  await app.close()
  await cleanupUsers(source, users)
  for (const id of ids) {
    await source.query('DELETE FROM application_transfer_runs WHERE app_id=?', [id])
    await source.query('DELETE FROM application_task_claims WHERE app_id=?', [id])
    await source.query('DELETE FROM application_releases WHERE app_id=?', [id])
    await source.query('DELETE FROM application_registry WHERE app_id=?', [id])
  }
  await source.destroy()
}
