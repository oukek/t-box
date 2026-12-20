import type { ApplicationManifest } from '@t-box/app-contracts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { validQuickActions, validQuickInput } from '@t-box/app-contracts'
import { chord, entries, fillDefaultKeys, formatKey, menuOptions, readPreferences, visibleEntry } from '../src/core/desktop/quick/model'
import { macQuickBridge } from '../src/core/desktop/quick/panel'

const action = { id: 'new', title: '新建', requiresLogin: true }
const app: ApplicationManifest = { id: 'demo', name: '示例', version: '1', description: '', icon: 'file', color: 'blue', skillIds: [], quickActions: [action] }
test('installed manifests expose cold entries without a runtime registration', () => {
  assert.deepEqual(entries([app], false).map((row) => row.id), ['menu', 'toggle', 'app:demo'])
  assert.equal(entries([app], true).at(-1)?.id, 'action:demo:new')
  assert.equal(entries([], true).length, 2)
  assert.equal(entries([{ ...app, quickActions: [{ ...action, requiresLogin: false }] }], false).at(-1)?.action, 'new')
})
test('quick actions cannot declare executable targets or pre-assign chords', () => {
  for (const rows of [[null], [action, action], [{ ...action, url: 'file:///' }], [{ ...action, key: 'Cmd+Q' }], [{ ...action, title: '  ' }]]) {
    assert.equal(validQuickActions(rows), false)
  }
})
test('use physical key codes, reject reserved shortcuts and corrupted bindings', () => {
  const keyboard = { ctrlKey: false, altKey: true, metaKey: true, shiftKey: false, code: 'KeyJ' }
  assert.equal(chord(keyboard), 'Alt+Cmd+J')
  assert.equal(formatKey(chord(keyboard)), '⌥⌘J')
  assert.equal(chord({ ...keyboard, code: 'KeyQ', altKey: false }), '')
  assert.equal(chord({ ...keyboard, metaKey: false, altKey: false }), '')
  assert.deepEqual(readPreferences('{').keys, {})
  assert.deepEqual(readPreferences(JSON.stringify({ keys: { menu: 'Ctrl+Cmd+Space', other: 'Ctrl+Cmd+Space', plain: 'X', quit: 'Cmd+Q' } })).keys, { menu: 'Ctrl+Cmd+Space' })
})

test('revoking a required grant removes the action but keeps normal launch available', () => {
  const apps = [{ ...app, quickActions: [{ ...action, requiredGrants: ['demo.write'] }] }]
  assert.equal(entries(apps, true, () => ['demo.write']).at(-1)?.action, 'new')
  assert.equal(entries(apps, true, () => []).at(-1)?.id, 'app:demo')
})

test('only the packaged Mac host with the native quick handler exposes settings', () => {
  const handler = { async postMessage<T>() {
    return [] as T
  } }
  const host = { location: { protocol: 'tauri:', host: 'localhost' }, __TBOX_DESKTOP_KEY__: 'desktop', webkit: { messageHandlers: { arkQuick: handler } } }
  assert.equal(macQuickBridge(host), handler)
  for (const protocol of ['https:', 'http:', 'capacitor:']) {
    assert.equal(macQuickBridge({ ...host, location: { protocol, host: 'localhost' } }), undefined)
  }
  assert.equal(macQuickBridge({ ...host, webkit: undefined }), undefined)
  assert.equal(macQuickBridge({ ...host, __TBOX_DESKTOP_KEY__: undefined }), undefined)
})

test('menu preferences migrate without losing pins or hotkeys and ignore malformed options', () => {
  const legacy = { enabled: false, pins: ['app:demo'], keys: { 'app:demo': 'Ctrl+Cmd+J' } }
  assert.deepEqual(readPreferences(JSON.stringify(legacy)), { ...legacy, menu: menuOptions() })
  const prefs = readPreferences(JSON.stringify({ ...legacy, menu: { apps: false, quit: false, actions: 'false', unknown: true } }))
  assert.deepEqual(prefs.menu, { ...menuOptions(), apps: false, quit: false })
  const rows = entries([app], true)
  assert.deepEqual(rows.filter((row) => visibleEntry(row, prefs.menu)).map((row) => row.id), ['action:demo:new'])
  assert.equal(prefs.keys['app:demo'], 'Ctrl+Cmd+J')
  assert.deepEqual(readPreferences(JSON.stringify(prefs)), prefs)
})

test('native defaults do not overwrite previous choices, conflicts, or an explicit clear', () => {
  const commands = [{ id: 'launcher', title: '快速启动', defaultKey: 'Ctrl+Cmd+Space' }]
  const fresh = readPreferences(null)
  fillDefaultKeys(fresh, commands)
  assert.equal(fresh.keys.launcher, 'Ctrl+Cmd+Space')
  assert.equal(formatKey(fresh.keys.launcher), '⌃⌘空格')
  for (const state of [{ keys: { launcher: 'Alt+Cmd+L' } }, { keys: { toggle: 'Ctrl+Cmd+Space' } }, { keys: {}, unbound: ['launcher'] }]) {
    const prefs = readPreferences(JSON.stringify(state))
    fillDefaultKeys(prefs, commands)
    assert.deepEqual(prefs.keys, state.keys)
  }
})

test('only explicitly declared input actions can accept arguments or search content', () => {
  const declaration = { action: 'new', search: true }
  assert.equal(validQuickInput(declaration, [action]), true)
  for (const invalid of [null, { action: 'another' }, { action: 'new', url: 'https://example.com' }, { ...declaration, search: 'true' }]) {
    assert.equal(validQuickInput(invalid, [action]), false)
  }
  assert.equal(entries([app], true).at(-1)?.input, undefined)
  assert.deepEqual(entries([{ ...app, quickInput: declaration }], true).at(-1)?.input, { name: '示例', search: true })
  assert.equal(entries([{ ...app, quickInput: declaration }], false).at(-1)?.input, undefined)
})

test('native capture tools use the Mac menu without app metadata or shortcut collisions', () => {
  const screenshot = { id: 'capture', title: '截图', nativeMenu: true, defaultKey: 'Ctrl+Cmd+X' }
  const commands = [screenshot, { id: 'launcher', title: '快速启动', defaultKey: 'Ctrl+Cmd+Space' }]
  const prefs = readPreferences(null)
  fillDefaultKeys(prefs, commands)
  assert.deepEqual(prefs.keys, { capture: 'Ctrl+Cmd+X', launcher: 'Ctrl+Cmd+Space' })
  assert.equal(formatKey(prefs.keys.capture), '⌃⌘X')
  assert.equal(visibleEntry(screenshot, menuOptions({ apps: false, actions: false })), true)
  for (const state of [{ keys: { menu: 'Ctrl+Cmd+X' } }, { unbound: ['capture'] }]) {
    const saved = readPreferences(JSON.stringify(state))
    fillDefaultKeys(saved, commands)
    assert.equal(saved.keys.capture, undefined)
  }
})
