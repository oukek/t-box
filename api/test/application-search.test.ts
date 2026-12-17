import type { AppRelease } from '@t-box/app-contracts'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { ApplicationSearch } from '../src/application-platform/search.js'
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
