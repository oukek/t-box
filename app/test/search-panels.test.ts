import type { ApplicationBridgeEvent, HostMethod, SearchPanel } from '@t-box/app-contracts'
import type { PanelSource } from '../src/core/search-panels/sources'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createAppClient } from '@t-box/app-sdk'
import { calculate } from '../../apps/calculator/contracts/src/calculate'
import { calculationHistory, historyKey } from '../../apps/calculator/contracts/src/history'
import { calculatorPanel } from '../../apps/calculator/shell/src/searchPanel'
import { converterPanel } from '../../apps/converter/web/src/searchPanel'
import { applicationStorage } from '../src/core/app-runtime/keyValueStore'
import { matchPanel, replacePanelQuery } from '../src/core/search-panels/match'
import { createPanelScope, registeredPanel } from '../src/core/search-panels/registry'
import { createPanelSession, panelFields } from '../src/core/search-panels/session'
import { validFields, validPanel } from '../src/core/search-panels/validate'

const calc = { appId: 'calculator', name: '计算器', prefix: calculatorPanel.prefix, pattern: calculatorPanel.pattern }
const units = { appId: 'converter', name: '单位换算' }
const entries = [calc, units]
test('implicit calculation is local, explicit names win and arbitrary search text stays a search', () => {
  for (const term of ['2+3', '（2+3）×4', 'sin（30）', 'sqrt(9)+1', '12 mod 5', 'ANS*2', 'log2（8）', 'π', '1.2e3/4', '（(3）+2)', '3!']) {
    assert.deepEqual(matchPanel(term, entries), { query: term, source: calc, ambiguous: false })
  }
  for (const term of ['12', '2026-12-19', '2025/1/1', '+8613512345678', '1.2.0', 'Calculator', '微信（工作）', '2+notes', 'https://a/b', '100%完成', '安装应用', '']) {
    assert.equal(matchPanel(term, entries), undefined, term)
  }
  for (const term of ['= 123', '  计算器 123', 'CALCULATOR 123']) {
    assert.deepEqual(matchPanel(term, entries), { query: '123', source: calc, ambiguous: false })
  }
  assert.deepEqual(matchPanel('单位换算 2+2', entries), { query: '2+2', source: units, ambiguous: false })
  assert.deepEqual(matchPanel('单位换算 2+2', [...entries, { ...units, appId: 'other' }]), { ambiguous: true })
  assert.deepEqual(matchPanel(replacePanelQuery(units, '=2+2'), entries), { query: '=2+2', source: units, ambiguous: false })
})

test('panel vocabulary limits actions, field names, malformed layouts and markup', () => {
  const view = { kind: 'field', id: 'price', text: '单价', value: '10' } as const
  const base = { view, actions: [{ id: 'submit', type: 'callback', title: '确认' }], primary: 'submit' }
  assert.equal(validPanel(base), true)
  assert.deepEqual(panelFields(view), { price: '10' })
  assert.equal(validFields({ injected: '' }, new Set(['price'])), false)
  for (const invalid of [
    { ...base, primary: 'unknown' },
    { ...base, actions: [...base.actions, ...base.actions] },
    { ...base, view: { ...view, id: '__proto__' } },
    { ...base, view: { kind: 'split', children: [view, view] } },
    { ...base, view: { kind: 'html', text: '<script>' } },
    { ...base, view: { kind: 'item', text: '', value: '1', action: 'missing' } },
    { view: { kind: 'column', children: Array.from({ length: 100 }, () => ({ kind: 'text', text: '' })) } },
    { ...base, actions: [{ id: 'submit', type: 'open', title: '打开', appId: 'other' }] },
    { ...base, actions: [{ id: 'submit', type: 'open', title: '打开', url: 'https://test.invalid' }] },
  ]) {
    assert.equal(validPanel(invalid), false)
  }
})

function storageEnvironment(t: import('node:test').TestContext) {
  const map = new Map<string, string>()
  const store = {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => map.set(key, value),
    removeItem: (key: string) => map.delete(key),
  }
  for (const [key, value] of [['window', new EventTarget()], ['localStorage', store]] as const) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    t.after(() => {
      if (original) {
        Object.defineProperty(globalThis, key, original)
      } else {
        Reflect.deleteProperty(globalThis, key)
      }
    })
  }
  return map
}

test('history migrates once, stays scoped, updates sibling windows and respects clears and revocation', async (t) => {
  const map = storageEnvironment(t)
  map.set('legacy-user', '["old"]')
  let allowed = true
  const check = () => {
    if (!allowed) {
      throw new Error('revoked')
    }
  }
  const key = 'history.v1'
  const get = (app: string, user: string, id: string) => applicationStorage(app, user, id.repeat(64), app === 'a' ? { [key]: (id) => 'legacy-' + id } : undefined, check)
  const one = get('a', 'user', 'a')
  const two = get('a', 'user', 'a')
  const other = get('b', 'user', 'b')
  const account = get('a', 'different', 'c')
  const events: string[] = []
  const stop = two.subscribe((key) => events.push(key))
  assert.deepEqual(await one.get(key), ['old'])
  await Promise.all([one.prepend(key, 'first', 3), two.prepend(key, 'second', 3)])
  assert.deepEqual(await one.get(key), ['second', 'first', 'old'])
  assert.equal(await account.get(key), null)
  assert.equal(await other.get(key), null)
  await other.set(key, ['isolated'])
  await account.set(key, ['private'])
  assert.deepEqual(events, [key, key])
  await one.set(key, [])
  assert.deepEqual(await two.get(key), [])
  stop()
  await one.prepend(key, 'x'.repeat(35000), 20)
  await one.prepend(key, 'y'.repeat(35000), 20)
  assert.deepEqual((await two.get(key) as string[]).map((s) => s[0]), ['y'])
  assert.equal(events.length, 3)
  allowed = false
  await assert.rejects(one.get(key), /revoked/)
  await assert.rejects(async () => one.prepend(key, 'x', 1), /revoked/)
})

test('previews are read-only. Confirmation, successful copy and history editing share one list', async (t) => {
  storageEnvironment(t)
  const storage: NonNullable<PanelSource['storage']> = (check) =>
    applicationStorage(calc.appId, 'owner', 'a'.repeat(64), undefined, check)
  const read = async () => calculationHistory(await storage(() => {}).get(historyKey))
  const source: PanelSource = { ...calc, provider: calculatorPanel, storage }
  let current = true
  let copied = ''
  let blocked = true
  let refresh = 0
  const session = createPanelSession({
    current: (entry) => entry === source && current,
    invalidate() {
      refresh++
    },
    async open() {
      assert.fail('unexpected open')
    },
    async copy(value) {
      if (blocked) {
        throw new Error('denied')
      }
      copied = value
    },
  })
  for (const term of ['1', '1+', '1+2', '1+23', '1/0', 'log2（8）+max（2，7）']) {
    assert.ok(await session.render(source, term))
  }
  assert.deepEqual(await read(), [])
  const result = (await session.render(source, '（3+2）*4'))!
  await assert.rejects(session.invoke(result.ticket, 'copy', {}), /denied/)
  assert.deepEqual(await read(), [])
  blocked = false
  await Promise.all([session.invoke(result.ticket, 'copy', {}), session.invoke(result.ticket, 'copy', {})])
  assert.equal(copied, '20')
  assert.equal((await read()).length, 1)
  const next = (await session.render(source, 'ANS-22'))!
  assert.deepEqual(await session.invoke(next.ticket, 'continue', {}), { type: 'fill', text: '(-2)' })
  const confirmed = (await session.render(source, '(-2)'))!
  await session.invoke(confirmed.ticket, 'copy', {})
  assert.equal((await read()).length, 2)
  assert.equal(copied, '-2')
  const history = (await session.render(source, ''))!
  assert.equal(await session.invoke(result.ticket, 'copy', {}), undefined)
  assert.deepEqual(await session.invoke(history.ticket, 'restore-0', {}), { type: 'fill', text: 'ANS-22' })
  const restored = (await session.render(source, 'ANS-22'))!
  assert.equal((restored.panel.actions?.find((a) => a.type === 'copy'))?.value, '-2')
  assert.equal((await read()).length, 2)
  const preview = await session.invoke(restored.ticket, 'clear', {})
  assert.ok(preview?.type === 'render')
  assert.equal((await read()).length, 2)
  const cleared = await session.invoke(preview.updated.ticket, 'confirmClear', {})
  assert.ok(cleared?.type === 'render')
  assert.deepEqual(await read(), [])
  assert.equal(refresh, 0)
  await storage(() => {}).set(historyKey, [])
  assert.equal(refresh, 1)
  current = false
  assert.equal(await session.invoke(cleared.updated.ticket, 'copy', {}), undefined)
  assert.equal(await session.render(source, '10+1'), undefined)
  session.clear()
})

test('public SDK registration renders an independent conversion panel, handles callbacks, cancellation and disposal', async () => {
  const binding = { appId: 'converter', releaseId: 'r1', generation: 2, subject: 'account-A' }
  let receive: (event: ApplicationBridgeEvent) => void = () => {}
  const scope = createPanelScope('window-1', () => true, (name, data) => receive({ type: 'event', name, data }))
  const client = createAppClient({
    async call<T>(method: HostMethod, args: unknown): Promise<T> {
      return scope.request(binding, method, args as Record<string, unknown>) as T
    },
    listen(fn) {
      receive = fn
      return () => {}
    },
    close() {
      scope.clear()
    },
  })
  const messages: string[] = []
  let canceled = false
  await assert.rejects(client.search.registerPanel(converterPanel, { previewOnSelect: 'false' as unknown as boolean }), /previewOnSelect/)
  await assert.rejects(client.search.registerPanel(converterPanel, { menu: { titles: [{ id: 'bad', label: 'bad', format: 'HHH' }] } }))
  assert.equal(registeredPanel(binding), undefined)
  const titles = [{ id: 'badge', label: '本机单位', text: 'km' }]
  const island = { label: '单位换算', symbol: 'widget' as const }
  const unregister = await client.search.registerPanel(async (request) => {
    if (request.surface === 'island') {
      return { view: { kind: 'text', text: request.size === 'compact' ? '摘要' : '详情' } }
    }
    messages.push(request.query)
    if (request.surface === 'menu') {
      return { view: { kind: 'text', text: '单位面板' } }
    }
    if (request.query === 'pending') {
      await new Promise<void>((resolve) => request.signal.addEventListener('abort', () => {
        canceled = true
        resolve()
      }, { once: true }))
    }
    if (request.action === 'ping') {
      return { view: { kind: 'text', text: request.fields.price! } }
    }
    if (request.query === 'fields') {
      return { view: { kind: 'field', id: 'price', text: '值' }, actions: [{ type: 'callback', id: 'ping', title: '提交' }] }
    }
    return converterPanel(request)
  }, { previewOnSelect: true, menu: { titles, island } })
  await assert.rejects(client.search.registerPanel(converterPanel))
  const registration = registeredPanel(binding)!
  assert.ok(registration)
  assert.equal(registration.previewOnSelect, true)
  assert.deepEqual(registration.menu, { titles, island })
  for (const size of ['compact', 'detail'] as const) {
    const surface = createPanelSession({ surface: 'island', size, current: () => registeredPanel(binding) === registration, invalidate() {}, async open() {}, async copy() {} })
    const result = await surface.render({ ...units, registration }, '')
    assert.deepEqual(result?.panel.view, { kind: 'text', text: size === 'compact' ? '摘要' : '详情' })
    surface.clear()
  }
  const menu = createPanelSession({ surface: 'menu', current: () => registeredPanel(binding) === registration, invalidate() {}, async open() {}, async copy() {} })
  const menuResult = await menu.render({ ...units, registration }, '')
  assert.deepEqual(menuResult?.panel.view, { kind: 'text', text: '单位面板' })
  menu.clear()
  assert.equal(registeredPanel({ ...binding, generation: 3 }), undefined)
  assert.equal(registeredPanel({ ...binding, subject: 'account-B' }), undefined)
  assert.equal(registeredPanel({ ...binding, releaseId: 'r2' }), undefined)
  const source: PanelSource = { ...units, registration }
  let opened: unknown
  const session = createPanelSession({
    current: () => registeredPanel(binding) === registration,
    invalidate() {},
    async copy() {},
    async open(appId, params) {
      opened = { appId, params }
    },
  })
  const late = session.render(source, 'pending')
  await new Promise<void>((resolve) => setImmediate(resolve))
  const view = await session.render(source, '3 km to m')
  assert.ok(view)
  assert.equal(await late, undefined)
  assert.ok(canceled)
  assert.equal(view.panel.view.kind, 'column')
  assert.equal(view.panel.actions?.find((action) => action.type === 'copy')?.value, '3000 m')
  await session.invoke(view.ticket, 'open', {})
  assert.deepEqual(opened, { appId: 'converter', params: { category: 'length', value: '3', from: 'km', to: 'm' } })
  const form = (await session.render(source, 'fields'))!
  assert.equal(await session.invoke(form.ticket, 'ping', { extra: '' }), undefined)
  const rendered = await session.invoke(form.ticket, 'ping', { price: '42' })
  assert.ok(rendered?.type === 'render')
  assert.deepEqual(rendered.updated.panel, { view: { kind: 'text', text: '42' } } satisfies SearchPanel)
  assert.deepEqual(messages, ['', 'pending', '3 km to m', 'fields', 'fields'])
  await unregister()
  assert.equal(registeredPanel(binding), undefined)
  assert.equal(await session.render(source, '3 km to m'), undefined)
  await client.search.registerPanel(converterPanel)
  client.dispose()
  assert.equal(registeredPanel(binding), undefined)
})

test('continue fills immediately while the storage lock is held and checks the original grant on commit', async (t) => {
  storageEnvironment(t)
  const descriptor = Object.getOwnPropertyDescriptor(navigator, 'locks')
  const jobs: (() => void)[] = []
  Object.defineProperty(navigator, 'locks', { configurable: true, value: {
    request: (_key: string, run: () => unknown) => new Promise((resolve, reject) => {
      jobs.push(() => {
        try {
          resolve(run())
        } catch (error) {
          reject(error)
        }
      })
    }),
  } })
  t.after(() => {
    if (descriptor) {
      Object.defineProperty(navigator, 'locks', descriptor)
    } else {
      Reflect.deleteProperty(navigator, 'locks')
    }
  })
  const store: NonNullable<PanelSource['storage']> = (check) =>
    applicationStorage('calculator', 'owner', 'e'.repeat(64), undefined, check)
  const source: PanelSource = { ...calc, provider: calculatorPanel, storage: store }
  const read = async () => calculationHistory(await store(() => {}).get(historyKey))
  let authorized = true
  let invalidated = 0
  const session = createPanelSession({
    current: () => authorized,
    invalidate() {
      invalidated++
    },
    async open() {},
    async copy() {},
  })
  const first = (await session.render(source, '1-3'))!
  const result = await session.invoke(first.ticket, 'continue', {})
  assert.deepEqual(result, { type: 'fill', text: '(-2)' })
  assert.equal(jobs.length, 1)
  assert.deepEqual(await read(), [])
  const squared = (await session.render(source, '(-2)^2'))!
  assert.equal(squared.panel.actions?.find((action) => action.type === 'copy')?.value, '4')
  jobs.shift()!()
  assert.equal((await read())[0]?.input.values.expression, '1-3')
  assert.equal(invalidated, 1)
  await session.invoke(squared.ticket, 'continue', {})
  authorized = false
  session.clear()
  jobs.shift()!()
  assert.equal((await read()).length, 1)
})

test('history caps the expanded panel at 20, skips corrupt rows and restores RAD and ANS before opening', async (t) => {
  storageEnvironment(t)
  const storage: NonNullable<PanelSource['storage']> = (check) =>
    applicationStorage(calc.appId, 'owner', 'a'.repeat(64), undefined, check)
  const source: PanelSource = { ...calc, provider: calculatorPanel, storage }
  const records = Array.from({ length: 23 }, (_, index) => {
    const expression = index === 0 ? 'cos（pi）+ANS' : index + '+1'
    const input = { kind: 'scientific' as const, values: { expression, angle: 'rad', ans: '8' } }
    return { id: String(index), input, result: calculate(input), time: new Date().toISOString() }
  })
  const rows = [null, { ...records[0], result: { items: [] } }, ...records]
  await storage(() => {}).set(historyKey, rows)
  assert.equal(calculationHistory(rows).length, 20)
  let opened: unknown
  const session = createPanelSession({
    current: (entry) => entry === source,
    invalidate() {},
    async open(appId, params, quick) {
      opened = { appId, params, quick }
    },
    async copy() {
      assert.fail('editing should not copy')
    },
  })
  const history = (await session.render(source, ''))!
  const count = (panel: SearchPanel) => panel.actions?.filter((action) => action.id.startsWith('restore-')).length
  assert.equal(count(history.panel), 3)
  const more = await session.invoke(history.ticket, 'more', {})
  assert.ok(more?.type === 'render')
  assert.equal(count(more.updated.panel), 20)
  const edit = await session.invoke(more.updated.ticket, 'restore-0', {})
  assert.deepEqual(edit, { type: 'fill', text: 'cos（pi）+ANS' })
  const current = (await session.render(source, 'cos（pi）+ANS'))!
  assert.equal(current.panel.actions?.find((action) => action.type === 'copy')?.value, '7')
  await session.invoke(current.ticket, 'open', {})
  assert.deepEqual(opened, { appId: 'calculator', quick: true, params: {
    kind: 'scientific',
    expression: 'cos（pi）+ANS',
    angle: 'rad',
    ans: '8',
  } })
  assert.deepEqual(await storage(() => {}).get(historyKey), rows)
})

test('changing the active registered window discards its outstanding query without dispatching it to another window', async () => {
  const binding = { appId: 'converter', releaseId: 'r1', generation: 3, subject: 'owner' }
  let front = 'first'
  const sent: string[] = []
  const start = (key: string) => {
    const scope = createPanelScope(key, () => front === key, (name) => sent.push(key + '/' + name))
    scope.request(binding, 'search.registerPanel', { registrationId: key })
    return scope
  }
  const first = start('first')
  const second = start('second')
  const original = registeredPanel(binding)!
  const session = createPanelSession({
    current: (entry) => registeredPanel(binding) === entry.registration,
    invalidate() {},
    async open() {},
    async copy() {},
  })
  const pending = session.render({ ...units, registration: original }, 'private')
  session.discardStaleSource()
  assert.deepEqual(sent, ['first/search.request'])
  front = 'second'
  session.discardStaleSource()
  assert.equal(await pending, undefined)
  assert.notEqual(registeredPanel(binding), original)
  assert.deepEqual(sent, ['first/search.request', 'first/search.cancel'])
  first.clear()
  second.clear()
})
