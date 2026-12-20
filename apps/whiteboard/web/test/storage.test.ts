import type { ApplicationContext, AppTransport, DatabaseDocument, DatabasePayload, DatabaseWrite } from '@t-box/app-sdk'
import type { Board, BoardEntry } from '@t-box/whiteboard-contracts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createAppClient } from '@t-box/app-sdk'
import { BoardError } from '@t-box/whiteboard-contracts'
import { block, emptyBoard } from '../src/drawing/document'
import { behind, Library } from '../src/storage/library'
import { createWorkspace } from '../src/storage/workspace'

function context(platform = 'web', local = false) {
  return {
    access: local ? 'local' : 'online',
    appId: 'whiteboard',
    subject: 'member.a',
    generation: 13,
    releaseId: 'release-a',
    platform,
    capabilities: ['api.invoke'],
    permissions: ['list', 'load', 'save', 'versions', 'generate', 'eligibility'].map((name) => 'whiteboard.' + name),
  } as unknown as ApplicationContext
}
function sample(title = '本机草稿') {
  return { ...emptyBoard(title), blocks: [block('rect', 0, 0, 100, 45, title)] }
}
function fail(code: string): never {
  throw Object.assign(new Error(code), { code })
}

function memoryHost() {
  const indexes = new Map<string, DatabaseDocument>()
  const data = new Map<string, string>()
  let revision = 0
  const writes: { key: string, label: string, title: string }[] = []
  const receipts = new Map<string, BoardEntry>()
  const remote = new Map<string, { entry: BoardEntry, board: Board, label?: string }>()
  const state = {
    offline: false,
    allowed: true,
    loseLocalAck: false,
    loseRemoteAck: false,
    openFailures: 0,
    opens: 0,
    denied: false,
    online: context(),
    identity: 'member.a' as string | null,
    checks: 0,
    hold: undefined as Promise<void> | undefined,
    api: [] as string[],
  }
  function client() {
    return createAppClient({
      listen: () => () => {},
      async call(method, input, options) {
        if (state.denied) {
          fail('SESSION_CHANGED')
        }
        if (method === 'auth.session') {
          return { status: state.identity ? 'signed_in' : 'signed_out', subject: state.identity }
        }
        if (method === 'runtime.context') {
          state.checks++
          assert.deepEqual(input, { online: true })
          if (state.offline) {
            fail('NETWORK_REQUIRED')
          }
          return state.online
        }
        if (method === 'api.invoke') {
          const a = input as { method: string, arguments: { board: Board, id: string, label: string, revision: number } }
          state.api.push(a.method)
          if (state.offline) {
            fail('NETWORK_REQUIRED')
          }
          if (a.method === 'eligibility') {
            await state.hold
            return { available: state.allowed }
          }
          if (a.method === 'list') {
            return { rows: [...remote.values()].map((r) => r.entry) }
          }
          if (a.method === 'versions') {
            const { entry, label } = remote.get(a.arguments.id)!
            return { rows: [{ revision: entry.revision, label, updated: entry.updated }] }
          }
          if (a.method === 'load') {
            return structuredClone(remote.get(a.arguments.id))
          }
          assert.equal(a.method, 'save')
          const { board, label } = a.arguments
          const key = options!.idempotencyKey!
          assert.ok(key)
          writes.push({ key, label, title: board.title })
          if (receipts.has(key)) {
            return { entry: receipts.get(key)! }
          }
          if ((remote.get(board.id)?.entry.revision ?? 0) !== a.arguments.revision) {
            throw BoardError.BOARD_CONFLICT()
          }
          const entry = {
            id: board.id,
            title: board.title,
            count: board.blocks.length,
            pinned: false,
            deleted: false,
            updated: new Date().toISOString(),
            revision: a.arguments.revision + 1,
          }
          receipts.set(key, entry)
          remote.set(board.id, { board: structuredClone(board), entry, label })
          if (state.loseRemoteAck) {
            state.loseRemoteAck = false
            fail('REQUEST_TIMEOUT')
          }
          return { entry }
        }
        if (method === 'storage.set') {
          return
        }
        assert.equal(method, 'database.request')
        const args = input as {
          op: string
          query: { equals?: string, offset?: number, limit?: number }
          expectedRevision: number
          payloads?: DatabasePayload[]
          writes: DatabaseWrite[]
          id: string
        }
        if (args.op === 'open') {
          state.opens++
          if (state.openFailures > 0) {
            state.openFailures--
            fail('DATABASE_UNAVAILABLE')
          }
          return { revision }
        }
        if (args.op === 'find') {
          const { equals, offset = 0, limit = 50 } = args.query
          const matches = [...indexes.values()].filter((d) => !equals || d.id === equals)
          return { revision, total: matches.length, rows: structuredClone(matches.slice(offset, offset + limit)) }
        }
        if (args.op === 'payload') {
          return data.get(args.id) ?? null
        }
        assert.ok(['write', 'commit'].includes(args.op))
        if (args.expectedRevision !== undefined && args.expectedRevision !== revision) {
          fail('DATABASE_CONFLICT')
        }
        for (const write of args.writes) {
          assert.equal(write.action, 'put')
          if (write.action === 'put' && write.collection === 'boards') {
            indexes.set(write.document.id, structuredClone(write.document))
          }
        }
        for (const p of args.payloads ?? []) {
          if (p.data === null) {
            data.delete(p.id)
          } else {
            data.set(p.id, p.data)
          }
        }
        revision++
        if (state.loseLocalAck) {
          state.loseLocalAck = false
          fail('REQUEST_TIMEOUT')
        }
        return { revision }
      },
    } as AppTransport)
  }
  return { client, state, data, remote, receipts, writes }
}

test('transient open recovers without relaunch, uncertain local commit resolves once and denied access stays denied', async () => {
  const host = memoryHost()
  const lib = new Library(host.client(), context())
  const board = sample()
  host.state.openFailures = 2
  await assert.rejects(lib.local.entries(), { code: 'DATABASE_UNAVAILABLE' })
  host.state.loseLocalAck = true
  const entry = await lib.local.write(board, 0)
  assert.equal(entry.revision, 1)
  assert.equal(host.data.size, 1)
  assert.equal(host.state.opens, 3)
  assert.deepEqual(await lib.local.read(board.id, entry.revision), board)
  host.state.denied = true
  await assert.rejects(lib.local.write(board, 1), { code: 'SESSION_CHANGED' })
  assert.equal(host.state.opens, 3)
  lib.dispose()
})

test('two windows cannot advance the open editor behind its back or overwrite a newer document', async () => {
  const host = memoryHost()
  const one = createWorkspace(host.client(), context(), () => {})
  const two = createWorkspace(host.client(), context(), () => {})
  const board = sample()
  one.show(board)
  assert.ok(await one.save(board))
  const { entry } = await two.library.open(board.id)
  two.show(board, entry)
  assert.ok(await one.save({ ...board, title: '窗口甲' }))
  await two.refreshLocal()
  assert.equal(two.current.value?.revision, 1)
  assert.equal(await two.save({ ...board, title: '窗口乙' }), false)
  assert.equal(two.conflict.value, 'local')
  assert.equal(await two.finish(), false)
  await two.recoverCopy()
  assert.notEqual(two.start.value?.id, board.id)
  assert.equal(two.start.value?.title, '窗口乙 · 副本')
  assert.equal((await one.library.open(board.id)).board.title, '窗口甲')
  assert.equal(await two.finish(), true)
  assert.equal(host.writes.length, 0)
  one.dispose()
  two.dispose()
})

test('first upload keeps offline named versions after consent and never sends earlier local-only history', async () => {
  const host = memoryHost()
  const lib = new Library(host.client(), context())
  const board = sample('私密版本')
  await lib.local.write(board, 0, { label: '本机备忘' })
  await lib.local.write({ ...board, title: '可同步' }, 1, { cloud: true, label: '初版' })
  await lib.local.write({ ...board, title: '修改后' }, 2, { label: '复核' })
  for (let i = 3; i < 18; i++) {
    await lib.local.write({ ...board, title: '草稿' + (i + 1) }, i)
  }
  const head = (await lib.local.entry(board.id))!
  assert.equal(head.versions.filter((v) => v.label).length, 3)
  assert.equal(head.versions.filter((v) => !v.label).length, 8)
  assert.equal(host.data.size, head.versions.length)
  const saved = await lib.send(board.id)
  assert.equal(behind(saved), false)
  assert.deepEqual(host.writes.map((v) => [v.label, v.title]), [['初版', '可同步'], ['复核', '修改后'], ['', '草稿18']])
  assert.equal(saved.remote, 3)
  assert.equal(saved.synced, 18)
  assert.equal((await lib.local.read(board.id, 1)).title, '私密版本')
  lib.dispose()
})

test('lost server receipt is replayed before later changes across restarts, with no duplicate remote revision', async () => {
  const host = memoryHost()
  const lib = new Library(host.client(), context())
  const board = sample()
  await lib.local.write(board, 0, { cloud: true })
  host.state.loseRemoteAck = true
  await assert.rejects(lib.send(board.id), { code: 'REQUEST_TIMEOUT' })
  assert.equal((await lib.local.entry(board.id))!.sending, 1)
  lib.dispose()
  const next = new Library(host.client(), context())
  await next.local.write({ ...board, title: '恢复后的修改' }, 1)
  await Promise.all([next.send(board.id), next.send(board.id)])
  assert.equal(host.writes.length, 3)
  assert.equal(host.writes[0].key, host.writes[1].key)
  assert.equal(host.receipts.size, 2)
  assert.equal(host.remote.get(board.id)?.entry.title, '恢复后的修改')
  host.state.offline = true
  const cached = await next.open(board.id)
  assert.equal(cached.cached, true)
  assert.equal(cached.board.title, '恢复后的修改')
  await next.local.write({ ...board, title: '断网修改' }, cached.entry.revision)
  await assert.rejects(next.send(board.id), { code: 'NETWORK_REQUIRED' })
  assert.equal((await next.open(board.id)).board.title, '断网修改')
  host.state.offline = false
  const saved = await next.send(board.id)
  assert.equal(saved.remote, 3)
  assert.equal(host.remote.get(board.id)?.board.title, '断网修改')
  next.dispose()
})

test('remote conflict keeps a separate editable copy and reopens the server head under the original ID', async () => {
  const host = memoryHost()
  const ws = createWorkspace(host.client(), context(), () => {})
  const board = sample()
  const first = await ws.library.local.write(board, 0, { cloud: true })
  const initial = await ws.library.send(first.id)
  const other = host.remote.get(board.id)!
  other.entry.revision++
  other.board.title = other.entry.title = '另一台设备'
  ws.show(board, initial)
  await ws.save({ ...board, title: '本机断网修改' })
  await ws.sync(board.id)
  assert.equal(ws.conflict.value, 'cloud')
  await ws.recoverCopy()
  assert.equal(ws.start.value?.title, '本机断网修改 · 副本')
  assert.equal(ws.current.value?.remote, undefined)
  const original = await ws.library.open(board.id)
  assert.equal(original.board.title, '另一台设备')
  assert.equal(behind(original.entry), false)
  ws.dispose()
})

test('iOS, guest and revoked permissions do not even send a generation probe', async () => {
  for (const ctx of [context('ios'), context('web', true), { ...context(), permissions: [] }]) {
    const host = memoryHost()
    const ws = createWorkspace(host.client(), ctx, () => {})
    await ws.check()
    assert.equal(ws.ai.value, false)
    assert.deepEqual(host.state.api, [])
    ws.dispose()
  }
  const host = memoryHost()
  const ws = createWorkspace(host.client(), context(), () => {})
  await ws.check()
  assert.equal(ws.ai.value, true)
  host.state.allowed = false
  await ws.check()
  assert.equal(ws.ai.value, false)
  ws.dispose()
})

test('a local launch must revalidate the exact signed-in installation without delaying drawing', async () => {
  const host = memoryHost()
  const ws = createWorkspace(host.client(), context('web', true), () => {})
  host.state.offline = true
  await ws.resume()
  assert.equal(ws.library.cloud, false)
  assert.equal(ws.ai.value, false)
  const board = sample()
  ws.show(board)
  assert.equal(await ws.save(board), true)
  host.state.offline = false
  await Promise.all([ws.resume(), ws.refreshCloud()])
  assert.equal(host.state.checks, 2)
  assert.equal(ws.ai.value, true)
  assert.equal(ws.library.cloud, true)
  assert.deepEqual(host.state.api.sort(), ['eligibility', 'list'])
  assert.equal(host.writes.length, 0)
  ws.dispose()
  assert.equal(ws.library.cloud, false)
  assert.equal(ws.ai.value, false)
  assert.equal(await ws.library.connect(), false)
})

test('guest, another session, release, generation or app may not upgrade a local library', async () => {
  for (const [identity, override] of [
    [null, {}],
    ['other', {}],
    ['member.a', { subject: 'other' }],
    ['member.a', { appId: 'other' }],
    ['member.a', { generation: 15 }],
    ['member.a', { releaseId: 'other' }],
    ['member.a', { access: 'local' }],
    ['member.a', { permissions: [] }],
  ] as const) {
    const host = memoryHost()
    host.state.identity = identity
    host.state.online = { ...context(), ...override }
    const lib = new Library(host.client(), context('web', true))
    assert.equal(await lib.connect(), false)
    assert.equal(lib.generationAllowed, false)
    assert.equal(lib.cloud, false)
    assert.equal(host.state.checks, identity === 'member.a' ? 1 : 0)
    assert.deepEqual(host.state.api, [])
    lib.dispose()
  }
  const ios = memoryHost()
  ios.state.online = context('ios')
  const ws = createWorkspace(ios.client(), context('ios', true), () => {})
  await ws.resume()
  assert.equal(ws.library.cloud, true)
  assert.equal(ws.ai.value, false)
  assert.deepEqual(ios.state.api, [])
  ws.dispose()
})

test('offline, background, revoked and late eligibility responses cannot turn on generation', async () => {
  const host = memoryHost()
  const ws = createWorkspace(host.client(), context(), () => {})
  await ws.check()
  assert.equal(ws.ai.value, true)
  let resolve!: () => void
  host.state.hold = new Promise<void>((done) => {
    resolve = done
  })
  const checking = ws.check()
  ws.activity(true, false)
  assert.equal(ws.ai.value, false)
  resolve()
  await checking
  assert.equal(ws.ai.value, false)
  const calls = host.state.api.length
  ws.activity(false, true)
  await ws.check()
  assert.equal(host.state.api.length, calls)
  ws.activity(true, true)
  await ws.resume()
  assert.equal(ws.ai.value, true)
  host.state.denied = true
  await ws.check()
  assert.equal(ws.ai.value, false)
  ws.dispose()
})

test('too many named versions leave space for ordinary edits and all earlier names', async () => {
  const host = memoryHost()
  const lib = new Library(host.client(), context())
  const board = sample()
  let base = 0
  let full = false
  while (base < 200) {
    try {
      const next = await lib.local.write(board, base, { label: '"'.repeat(60) })
      base = next.revision
    } catch (error) {
      assert.match((error as { code: string }).code, /BOARD_LIMIT$/)
      full = true
      break
    }
  }
  assert.ok(full && base > 0)
  for (let i = 0; i < 12; i++) {
    const head = await lib.local.write({ ...board, title: '修改' + i }, base + i)
    assert.equal(head.versions.filter((v) => v.label).length, base)
    assert.ok(JSON.stringify({ index: JSON.stringify(head) }).length < 64000)
  }
  assert.equal(host.data.size, base + 8)
  lib.dispose()
})

test('a fresh client retains the latest remote name offline and fills missing names in older caches', async () => {
  const host = memoryHost()
  const board = sample()
  const library = new Library(host.client(), context())
  host.remote.set(board.id, {
    entry: { id: board.id, title: board.title, deleted: false, pinned: false, count: 1, revision: 201, updated: new Date().toISOString() },
    board,
    label: '外部设备的命名版本',
  })
  const downloaded = await library.download(board.id, 0)
  assert.equal(downloaded.entry.versions[0].label, '外部设备的命名版本')
  assert.equal(downloaded.entry.versions[0].remote, 201)
  assert.equal(downloaded.entry.versions[0].revision, 1)
  const legacy = structuredClone(downloaded.entry)
  legacy.versions[0].label = ''
  const versions = await library.versions(legacy)
  assert.equal(versions.length, 1)
  assert.equal(versions[0].label, '外部设备的命名版本')
  assert.equal(versions[0].location, 'local')
  assert.equal(versions[0].revision, 1)
  host.state.offline = true
  const saved = (await library.local.entry(board.id))!
  assert.equal(saved.versions[0].label, '外部设备的命名版本')
  assert.deepEqual(await library.version(board.id, versions[0]), board)
  library.dispose()
})

test('a deep link joins cold-start verification for updated remote content and can open the cache offline', async () => {
  const host = memoryHost()
  const first = new Library(host.client(), context())
  const board = sample()
  await first.local.write(board, 0, { cloud: true })
  await first.send(board.id)
  first.dispose()
  const latest = host.remote.get(board.id)!
  latest.entry.revision++
  latest.entry.title = latest.board.title = '远端新版本'
  const second = new Library(host.client(), context('web', true))
  const [, fresh] = await Promise.all([second.connect(), second.open(board.id)])
  assert.equal(host.state.checks, 1)
  assert.equal(fresh.board.title, '远端新版本')
  assert.equal(fresh.entry.remote, 2)
  second.dispose()
  host.state.offline = true
  const cold = new Library(host.client(), context('web', true))
  const cached = await cold.open(board.id)
  assert.equal(cached.cached, true)
  assert.equal(cached.board.title, '远端新版本')
  cold.dispose()
})
