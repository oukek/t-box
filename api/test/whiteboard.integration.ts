import type { Board, BoardEntry, BoardVersion } from '@t-box/whiteboard-contracts'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { diagramSpec, manifest } from '@t-box/whiteboard-contracts'
import { whiteboardSchema, WhiteboardService } from '@t-box/whiteboard-server'
import mysql from 'mysql2/promise'
import { getConfig } from '../src/config.js'
import { createDataSource } from '../src/db/data-source.js'
import { extendDatabase } from '../src/db/extensions.js'
import { assertDisposableDatabase } from './fixtures.js'

const dbName = 't_box_test_whiteboard_' + randomUUID().replaceAll('-', '')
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
    assert.equal(await extendDatabase(runner, [whiteboardSchema]), 1)
    assert.equal(await extendDatabase(runner, [whiteboardSchema]), 0)
  } finally {
    await runner.release()
  }
  let calls = 0
  let available = true
  let raw = JSON.stringify(diagramSpec.example)
  const audit = new Map<string, { status: string, analysis?: unknown }>()
  const service = new WhiteboardService(source, () => ({
    limit() {},
    available: async () => available,
    previous: async (id) => audit.get(id),
    record: async (id, analysis) => {
      audit.set(id, { status: 'succeeded', analysis })
    },
    text: async (id, input) => {
      assert.equal(input.supportsVision, false)
      assert(!JSON.stringify(input.content).includes('底图密文'))
      if (audit.has(id)) {
        throw Object.assign(new TypeError('duplicate'), { code: 'ER_DUP_ENTRY' })
      }
      audit.set(id, { status: 'running' })
      calls++
      return raw
    },
  }))
  const api = service.backend()
  const main = 'a'.repeat(64)
  const other = 'b'.repeat(64)
  const ctx = { appId: manifest.id, generation: 1, releaseId: 'whiteboard-1', subject: main }
  const install = { ...ctx, action: 'install' as const, operationId: randomUUID() }
  const receipt = await api.lifecycle(install)
  assert.deepEqual(await api.operation(install), receipt)
  await api.lifecycle({ ...install, subject: other, operationId: randomUUID() })
  const invoke = <T = unknown>(
    method: string,
    args: unknown,
    invocationId: string = randomUUID(),
    subject = main,
    generation = 1,
  ) => api.invoke({ ...ctx, generation, subject, method, arguments: args, invocationId }) as Promise<T>
  const id = randomUUID()
  const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/e5kAAAAASUVORK5CYII='
  const hash = createHash('sha256').update(Buffer.from(data, 'base64')).digest('hex')
  const board: Board = {
    format: 1,
    title: '退款流程',
    id,
    background: '#ffffff',
    paper: 'dots',
    blocks: [
      {
        id: 'n1',
        kind: 'rect',
        text: '审核凭证',
        x: 12,
        y: 42,
        w: 150,
        h: 66,
        fill: '#afdfdd',
        color: '#123456',
        size: 14,
        weight: 2,
      },
      {
        id: 'n2',
        kind: 'image',
        text: '底图密文',
        x: 202,
        y: 52,
        w: 102,
        h: 110,
        fill: 'none',
        color: '#123456',
        size: 14,
        weight: 2,
        asset: hash,
      },
    ],
    links: [{ id: 'a1', from: 'n1', to: 'n2', style: 'elbow', text: '是', color: '#187f7b' }],
  }
  const request = { board, pinned: true, deleted: false, revision: 0, label: '原始方案' }
  await assert.rejects(invoke('save', request), { code: 'BOARD_INVALID' })
  const image = { data, mime: 'image/png', hash }
  assert.deepEqual(await invoke('upload', image), { hash })
  assert.deepEqual(await invoke('upload', image), { hash })
  assert.deepEqual(await invoke('asset', { hash }), { data, mime: 'image/png' })
  await assert.rejects(invoke('asset', { hash }, randomUUID(), other), { code: 'BOARD_MISSING' })
  await assert.rejects(invoke('save', request, randomUUID(), other), { code: 'BOARD_INVALID' })
  const key = randomUUID()
  const initial = await invoke<{ entry: BoardEntry }>('save', request, key)
  assert.equal(initial.entry.revision, 1)
  assert.deepEqual(await invoke('save', request, key), initial)
  await assert.rejects(invoke('save', { ...request, pinned: false }, key), { code: 'BOARD_CONFLICT' })
  const list = await invoke<{ rows: BoardEntry[] }>('list', { search: '凭证' })
  assert.deepEqual(list.rows, [initial.entry])
  assert(!JSON.stringify(list).includes('底图密文'))
  assert.deepEqual(await invoke('list', {}, randomUUID(), other), { rows: [], next: null })
  await assert.rejects(invoke('load', { id }, randomUUID(), other), { code: 'BOARD_MISSING' })
  const search = service.searchProvider()
  const searchContext = { ...ctx, userId: 'a', signal: AbortSignal.timeout(5000) }
  assert.deepEqual(await search.find('审核', 10, searchContext), [{ id, title: board.title }])
  assert.deepEqual(await search.resolve(id, searchContext), { boardId: id })
  const concurrent = await Promise.allSettled(
    ['方案 A', '方案 B'].map((title) =>
      invoke('save', { ...request, board: { ...board, title }, revision: 1, label: '' }),
    ),
  )
  assert.equal(concurrent.filter((r) => r.status === 'fulfilled').length, 1)
  const old = await invoke<{ board: Board, label: string }>('load', { id, revision: 1 })
  assert.equal(old.label, '原始方案')
  assert.deepEqual(old.board, board)
  await invoke('save', { ...request, revision: 2, label: '恢复首次版本' })
  const restored = await invoke<{ entry: BoardEntry, label: string }>('load', { id })
  assert.equal(restored.entry.revision, 3)
  assert.equal(restored.label, '恢复首次版本')
  assert.notEqual((await invoke<{ board: Board }>('load', { id, revision: 2 })).board.title, board.title)
  for (let i = 3; i < 37; i++) {
    await invoke('save', { ...request, revision: i, label: '', deleted: i === 36 })
  }
  const versions = await invoke<{ rows: BoardVersion[] }>('versions', { id })
  assert.equal(versions.rows.length, 32)
  assert.deepEqual(
    versions.rows.filter((row) => row.label).map((row) => row.revision),
    [3, 1],
  )
  assert.equal(await search.resolve(id, searchContext), undefined)
  const prompt = { type: 'flow', description: '给退款审核画个流程图' }
  const generationKey = randomUUID()
  const diagram = await invoke('generate', prompt, generationKey)
  assert.deepEqual(diagram, { diagram: diagramSpec.example })
  assert.deepEqual(await invoke('generate', prompt, generationKey), diagram)
  assert.equal(calls, 1)
  await assert.rejects(invoke('generate', { ...prompt, description: '另一个请求' }, generationKey), {
    code: 'BOARD_CONFLICT',
  })
  await assert.rejects(invoke('generate', { ...prompt, board }), { code: 'BOARD_FORMAT' })
  raw = JSON.stringify({ ...diagramSpec.example, nodes: [], html: '<script></script>' })
  const malformed = randomUUID()
  await assert.rejects(invoke('generate', prompt, malformed), { code: 'BOARD_GENERATION' })
  await assert.rejects(invoke('generate', prompt, malformed), { code: 'BOARD_GENERATION' })
  assert.equal(calls, 2)
  available = false
  assert.deepEqual(await invoke('eligibility', {}), { available: false })
  await assert.rejects(invoke('generate', prompt), { code: 'BOARD_UNAVAILABLE' })
  assert.equal(calls, 2)
  await api.lifecycle({ ...install, action: 'uninstall', operationId: randomUUID() })
  await assert.rejects(invoke('load', { id }), { code: 'BOARD_ACCESS' })
  await api.lifecycle({ ...install, generation: 2, operationId: randomUUID() })
  await assert.rejects(invoke('load', { id }), { code: 'BOARD_ACCESS' })
  assert.deepEqual((await invoke<{ board: Board }>('load', { id }, randomUUID(), main, 2)).board, board)
  console.log(
    'Whiteboard MySQL checks passed: migrations, assets, account and installation isolation, revisions, recovery, concurrent edits, model validation and retries.',
  )
} finally {
  if (source.isInitialized) {
    await source.destroy()
  }
  await conn.query('DROP DATABASE ??', [dbName])
  await conn.end()
}
