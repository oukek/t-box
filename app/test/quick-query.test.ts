import type { ApplicationSearchResult } from '@t-box/app-contracts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { quickQueries } from '../src/core/desktop/quick/query'

const result: ApplicationSearchResult = { id: 'private', appId: 'demo', accountScope: 'test', releaseId: 'test-1', generation: 7, title: '文档' }
const entry = { id: 'action:demo:new', action: 'new', title: '新建', appId: 'demo', input: { name: '示例', search: true } }
function fixture() {
  const state = { active: true, query: '', destination: '', beforeReply: () => {}, beforeOpen: () => {} }
  const queries = quickQueries({
    current: (item) => state.active && item.generation === result.generation,
    entry: (id) => state.active && id === entry.id ? entry : undefined,
    preview: (appId, input) => ({ detail: appId + input }),
    async search(term, signal, appId) {
      state.query = appId + term
      state.beforeReply()
      if (signal.aborted) {
        state.query = 'canceled'
      }
      return { results: [result, { ...result, appId: 'other' }, { ...result, generation: 5 }], partial: false }
    },
    async resolve(item) {
      state.beforeOpen()
      return { appId: item.appId, params: { id: item.id } }
    },
    async open(destination) {
      state.destination = JSON.stringify(destination)
    },
  })
  return { state, queries }
}
test('local preview is independent of network, content handles are scoped and single-use', async () => {
  const { state, queries } = fixture()
  assert.deepEqual(queries.preview(entry.id, '123'), { detail: 'demo123' })
  await queries.search('other', '123')
  await queries.search(entry.id, 'a'.repeat(101))
  assert.equal(state.query, '')
  const { hits } = await queries.search(entry.id, '项目')
  assert.equal(state.query, 'demo项目')
  assert.equal(hits.length, 1)
  assert.deepEqual(Object.keys(hits[0]!).sort(), ['detail', 'handle', 'title'])
  assert.equal(await queries.open('private'), false)
  assert.equal(await queries.open(hits[0]!.handle), true)
  assert.equal(await queries.open(hits[0]!.handle), false)
  assert.deepEqual(JSON.parse(state.destination), { appId: 'demo', params: { id: 'private' } })
})

test('account switches, revocation, closing and newer queries invalidate outstanding hits', async () => {
  const { state, queries } = fixture()
  state.beforeReply = queries.clear
  assert.equal((await queries.search(entry.id, '旧查询')).hits.length, 0)
  assert.equal(state.query, 'canceled')
  state.beforeReply = () => {}
  const first = await queries.search(entry.id, '项目')
  const second = await queries.search(entry.id, '计划')
  assert.equal(await queries.open(first.hits[0]!.handle), false)
  state.beforeOpen = queries.clear
  assert.equal(await queries.open(second.hits[0]!.handle), false)
  const third = await queries.search(entry.id, '今日')
  state.beforeOpen = () => {
    state.active = false
  }
  assert.equal(await queries.open(third.hits[0]!.handle), false)
  assert.equal(state.destination, '')
})
