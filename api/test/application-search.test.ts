import type { AppRelease } from '@t-box/app-contracts'
import type { Actor } from '@t-box/app-server-sdk'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import Fastify from 'fastify'
import { ApplicationSearch, registerApplicationSearch } from '../src/application-platform/search.js'
import { ErrorCode } from '../src/error-codes.js'

test('search binds results to the live account, grant and installation', async () => {
  let granted = true
  let generation = 1
  let duringSearch = () => {}
  let duringOpen = () => {}
  const release = { appId: 'notes', releaseId: 'notes-1', platforms: ['web'], permissions: ['notes.list'] } as AppRelease
  const search = new ApplicationSearch({
    subject: (user, appId) => createHash('sha256').update(`${user}:${appId}`).digest('hex'),
    async assertActive(_user, appId, expected) {
      assert.equal(appId, 'notes')
      const permissions = granted ? ['notes.list'] : []
      if (expected && expected.generation !== generation) {
        throw ErrorCode.APP_RUNTIME_EXPIRED()
      }
      return { release, installation: { appId, releaseId: release.releaseId, generation, status: 'active', grants: permissions, targetReleaseId: null, operationId: null } }
    },
  })
  search.register({
    appId: 'notes',
    permission: 'notes.list',
    async find() {
      duringSearch()
      return [{ id: 'shared-id', title: '项目' }]
    },
    async resolve(id) {
      duringOpen()
      return { noteId: id }
    },
  })
  const signal = new AbortController().signal
  const first = (await search.find('account-a', '项目', 'web', signal)).results[0]!
  assert.ok(first)
  assert.deepEqual(await search.resolve('account-a', first, 'web', signal), { appId: 'notes', params: { noteId: 'shared-id' } })
  await assert.rejects(search.resolve('account-b', first, 'web', signal), { code: 'APP_PERMISSION_DENIED' })
  duringOpen = () => {
    granted = false
  }
  await assert.rejects(search.resolve('account-a', first, 'web', signal), { code: 'APP_PERMISSION_DENIED' })
  assert.equal((await search.find('account-a', '项目', 'web', signal)).results.length, 0)
  granted = true
  generation++
  await assert.rejects(search.resolve('account-a', first, 'web', signal), { code: 'APP_RUNTIME_EXPIRED' })
  duringSearch = () => {
    granted = false
  }
  assert.equal((await search.find('account-a', '项目', 'web', signal)).results.length, 0)
})

test('scoped content search reaches only the requested application and the original route still searches all', async () => {
  const requested: string[] = []
  const search = new ApplicationSearch({
    subject: (user, appId) => createHash('sha256').update(user + appId).digest('hex'),
    async assertActive(_user, appId) {
      const permissions = [appId + '.read']
      return {
        release: { appId, releaseId: appId + '-1', platforms: ['web'], permissions } as AppRelease,
        installation: { appId, releaseId: appId + '-1', generation: 1, status: 'active', grants: permissions, targetReleaseId: null, operationId: null },
      }
    },
  })
  for (const appId of ['notes', 'calendar']) {
    search.register({
      appId,
      permission: appId + '.read',
      async find(term) {
        requested.push(appId + '/' + term)
        return [{ id: 'item', title: term }]
      },
      async resolve(id) {
        return { id }
      },
    })
  }
  const server = Fastify()
  registerApplicationSearch(server, search, async () => ({ user: { id: 'test' }, sessionHash: 'session' }) as Actor)
  try {
    for (const [path, expected] of [['/notes', ['notes']], ['/calendar', ['calendar']], ['/unknown', []], ['', ['notes', 'calendar']]] as const) {
      requested.length = 0
      const reply = await server.inject({ method: 'GET', url: '/api/v1/host/search' + path, query: { q: '项目', platform: 'web' } })
      assert.equal(reply.statusCode, 200, reply.body)
      assert.equal(reply.headers['cache-control'], 'no-store')
      assert.deepEqual(requested, expected.map((id) => id + '/项目'))
      assert.deepEqual(reply.json().data.results.map((item: { appId: string }) => item.appId), expected)
    }
  } finally {
    await server.close()
  }
})
