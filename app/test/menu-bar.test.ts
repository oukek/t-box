import type { PanelSource } from '../src/core/search-panels/sources'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { validPanelMenu } from '@t-box/app-contracts'
import { JSDOM } from 'jsdom'
import { createServer } from 'vite'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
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

test('menu settings keep the two traffic rows in a single slot between other titles', async (t) => {
  // Desktop and web resolve different module graphs. Never invalidate the web workers'
  // optimizer directory when this test runs alongside their Vite middleware servers.
  const cacheDir = await mkdtemp(join(tmpdir(), 'tbox-menu-test-'))
  t.after(() => rm(cacheDir, { force: true, recursive: true }))
  const server = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    mode: 'desktop',
    cacheDir,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false, watch: null },
    logLevel: 'silent',
  })
  try {
    const { default: settings } = await server.ssrLoadModule('/src/core/desktop/quick/MenuBarSettings.vue')
    const sample = '↑ 11.8 K/s\n↓ 23.6 K/s'
    const app = { appId: 'sample', name: '示例', panelId: 'one', registration: { menu: { titles: [{ id: 'title', label: '名称', text: '本机' }] } } }
    const catalog = menuBarCatalog([app], [{
      id: 'machine:monitor',
      title: '系统监控',
      nativePanel: [{ metric: 'network', label: '实时网速', example: sample }, { metric: 'memory', label: '内存', example: '内存 58%' }],
    }])
    const modelValue = readMenuBar({ icon: false, titles: ['sample:title', '@monitor:network', '@monitor:memory'] })
    const html = await renderToString(createSSRApp(settings, { catalog, modelValue }))
    const fields = Array.from(JSDOM.fragment(html).querySelectorAll('.sample > span'))
    assert.deepEqual(fields.map((field) => field.textContent), ['本机', sample, '内存 58%'])
    assert.deepEqual(fields.map((field) => field.classList.contains('stacked')), [false, true, false])
  } finally {
    await server.close()
  }
})

test('Mac tools expose display-only gauges alongside registered apps and preserve previous choices', () => {
  const native = {
    id: 'machine:monitor',
    title: '系统监控',
    nativePanel: ['network', 'cpu', 'memory', 'gpu', 'disk', 'temperature', 'fan'].map((metric) => ({
      metric,
      preferred: metric === 'network',
      label: metric,
      example: 'xx',
    })),
  }
  const time = { appId: 'time', name: '时间', panelId: 'one', provider: timePanel }
  const catalog = menuBarCatalog([time], [native, native])
  assert.equal(catalog.panels.length, 2)
  const fresh = resolveMenuBar(catalog)
  assert.deepEqual(fresh.titles.map((t) => t.key), ['@monitor:network'])
  assert.equal(fresh.selected, native.id)
  const previous = readMenuBar({ titles: ['time:time'], icon: false, panel: 'auto' })
  assert.equal(resolveMenuBar(catalog, previous).selected, 'one')
  assert.deepEqual(resolveMenuBar(catalog, { ...previous, titles: [] }).titles, [])
  const all = readMenuBar({ titles: catalog.titles.map((t) => t.key), panel: 'app:@monitor' })
  assert.equal(all.titles.length, 7)
  assert.equal(resolveMenuBar(catalog, all).selected, native.id)
  const off = resolveMenuBar(catalog, { ...all, panel: 'off' })
  assert.equal(off.titles.length, 7)
  assert.deepEqual(off.panels, [])
  const withoutNative = resolveMenuBar(menuBarCatalog([time]), all)
  assert.equal(withoutNative.selected, undefined)
  assert.equal(withoutNative.icon, true)
  assert.deepEqual(withoutNative.titles, [])
  assert.equal(resolveMenuBar(catalog, all).titles.length, 7)
  assert.deepEqual(readMenuBar({ titles: ['@monitor:network', '@monitor:network', '@:bad', '@monitor:x:y'] }).titles, ['@monitor:network'])
})

test('a regular panel registration cannot become a native tool or subscribe to system readings', () => {
  const source = { appId: 'sample', name: '示例', panelId: 'one', provider: timePanel }
  const invalid = menuBarCatalog([
    { ...source, appId: '@monitor' },
    { ...source, panelId: 'machine:monitor' },
  ], [{ id: 'app:sample', title: 'fake', nativePanel: [{ metric: 'cpu', label: 'cpu', example: '' }] }])
  assert.deepEqual(invalid, { panels: [], titles: [] })
  assert.equal(validPanelMenu({ titles: [{ id: 'x', label: 'x', metric: 'memory', text: '1' }] }), false)
})
