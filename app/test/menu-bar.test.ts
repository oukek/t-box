import type { PanelSource } from '../src/core/search-panels/sources'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { test } from 'node:test'
import { validPanelMenu } from '@t-box/app-contracts'
import { calculatorPanel } from '../../apps/calculator/shell/src/searchPanel'
import { calendarArtwork } from '../../apps/calendar/shell/src/quickArtwork'
import { calendarPanel } from '../../apps/calendar/shell/src/searchPanel'
import { timePanel } from '../../apps/time/shell/src/searchPanel'
import { menuBarCatalog, readMenuBar, resolveMenuBar } from '../src/core/desktop/quick/menuBar'
import { createPanelScope } from '../src/core/search-panels/registry'
import { createPanelSession } from '../src/core/search-panels/session'

test('only installed, menu-enabled providers contribute titles and independent previews', () => {
  const custom = { appId: 'example', name: '演示', panelId: 'one', registration: { menu: { titles: [{ id: 'state', label: '状态', text: '本机' }] } } }
  const list = menuBarCatalog([custom, { name: '独立', appId: 'demo', provider: timePanel, panelId: 'two' }, { name: '其他', appId: 'none', panelId: 'three' }])
  assert.equal(list.panels.length, 2)
  const saved = readMenuBar({ titles: ['demo:time', 'example:state', 'demo:time', 9, '../bad'], icon: false })
  assert.deepEqual(saved.titles, ['demo:time', 'example:state'])
  assert.equal(resolveMenuBar(list, saved).selected, 'two')
  assert.equal(resolveMenuBar(list, { ...saved, panel: 'example' }).selected, 'one')
  const collision = menuBarCatalog([{ ...custom, appId: 'off' }])
  assert.equal(resolveMenuBar(collision, { ...saved, panel: 'app:off' }).selected, 'one')
  assert.equal(resolveMenuBar(collision, { ...saved, panel: 'off' }).selected, undefined)
  assert.deepEqual(resolveMenuBar(list, { ...saved, panel: 'off' }).panels, [])
  assert.equal(resolveMenuBar(menuBarCatalog([]), saved).icon, true)
  assert.equal(resolveMenuBar(list, { ...saved, panel: 'removed' }).selected, undefined)
  assert.equal(resolveMenuBar(list, { ...saved, panel: 'removed' }).panels.length, 0)
})

test('untrusted menu registrations cannot supply code, spoof rows or create unbounded status labels', () => {
  const title = { id: 'short', label: '短时间', format: 'HH:mm' }
  for (const menu of [null, [], { html: '' }, { titles: [title, title] }, { titles: Array.from({ length: 10 }).fill(title) }, ...[{ format: 'foo' }, { format: 'MMMM' }, { format: 'EEE HH:m' }, { format: 'yyyyy' }, { format: '   ' }, { format: '年/' }, { format: 'HH:mm\n' }, { url: 'https://example.org' }, { id: 'a:b' }, { label: 'a\nb' }, { text: 'both' }]
    .map((override) => ({ titles: [{ ...title, ...override }] }))]) {
    assert.equal(validPanelMenu(menu), false)
  }
  assert.ok(validPanelMenu({ titles: [title] }))
  for (const format of ['M月d日 EEE HH:mm', 'yyyy-MM-dd', 'HH:mm:ss']) {
    assert.ok(validPanelMenu({ titles: [{ ...title, format }] }))
  }
  const scope = createPanelScope('key', () => true, () => {})
  const binding = { appId: 'sample', generation: 1, releaseId: '1', subject: 'user' }
  assert.throws(() => scope.request(binding, 'search.registerPanel', { registrationId: 'one', menu: { html: '' } }))
  scope.request(binding, 'search.registerPanel', { registrationId: 'one', menu: { titles: [title] } })
  scope.clear()
})

test('menu and search keep independent action tickets, app-specific content and account lifetimes', async () => {
  let valid = true
  const source: PanelSource = { name: '示例', appId: 'sample', provider: calendarPanel }
  const hooks = { current: () => valid, invalidate() {}, async open() {}, async copy() {} }
  const menu = createPanelSession({ ...hooks, surface: 'menu' })
  const search = createPanelSession(hooks)
  const first = await menu.render(source, '')
  const second = await search.render(source, '')
  assert.ok(first && second && first.ticket !== second.ticket)
  const details = (panel: unknown) => (JSON.stringify(panel).match(/"detail":"[^"]+"/g) ?? []).length
  assert.ok(details(first.panel) > details(second.panel))
  assert.equal(await menu.invoke(second.ticket, 'next', {}), undefined)
  assert.equal((await menu.invoke(first.ticket, 'next', {}))?.type, 'render')
  assert.equal((await search.invoke(second.ticket, 'previous', {}))?.type, 'render')
  const changed = await menu.render(source, '')
  valid = false
  menu.discardStaleSource()
  assert.equal(await menu.invoke(changed!.ticket, 'open', {}), undefined)
})

test('the calendar owns daily artwork and allows the installed app to keep a replacement image', () => {
  const today = new Date(2026, 11, 20)
  assert.equal(calendarArtwork(today, 'image'), undefined)
  assert.equal(calendarArtwork(today, undefined), undefined)
  assert.match(Buffer.from(calendarArtwork(today, 'calendar')!, 'base64').toString(), />20<\/text>/)
})

test('menu fill keeps the calculator keypad editable and survives preview refresh', async () => {
  const source: PanelSource = { name: '计算器', appId: 'calculator', provider: calculatorPanel }
  const session = createPanelSession({ surface: 'menu', current: () => true, invalidate() {}, async open() {}, async copy() {} })
  let view = await session.render(source, '12+3')
  assert.ok(view)
  for (const action of ['continue', 'key-plus', 'key-4']) {
    const result = await session.invoke(view.ticket, action, {})
    assert.ok(result?.type === 'render')
    view = result.updated
    assert.ok(view.panel.actions?.some(({ id }) => id === 'key-plus'))
  }
  const fresh = await session.render(source, '')
  assert.ok(fresh?.panel.actions?.some((action) => action.type === 'copy' && action.value === '19'))
  session.clear()
})
