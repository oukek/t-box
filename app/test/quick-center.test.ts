import type { ApplicationManifest } from '@t-box/app-contracts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { validQuickActions, validQuickInput } from '@t-box/app-contracts'
import { chord, entries, fillDefaultKeys, formatKey, menuOptions, readPreferences, visibleEntry } from '../src/core/desktop/quick/model'
import { macPermissions, macQuickBridge, syncMacPermissions } from '../src/core/desktop/quick/panel'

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

test('permission tools require a current native command and cannot be replayed across accounts', async () => {
  const requests: object[] = []
  const handler = { async postMessage<T>(data: object) {
    requests.push(data)
    return true as T
  } }
  const supported = [{ id: 'machine:permissions' }]
  syncMacPermissions('first', [{ id: 'machine:monitor' }], handler)
  assert.equal(typeof macPermissions.value, 'undefined')
  syncMacPermissions('first', supported, handler)
  const first = macPermissions.value!
  assert.equal(await first(), true)
  const pending = first()
  syncMacPermissions('second', supported, handler)
  assert.equal(await pending, false)
  assert.equal(await first(), false)
  assert.equal(await macPermissions.value!(), true)
  syncMacPermissions('', [], handler)
  assert.equal(typeof macPermissions.value, 'undefined')
  assert.deepEqual(requests, ['first', 'first', 'second'].map((scope) => ({ method: 'macPermissions', scope })))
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

const launcher = { id: 'launcher', title: '快速启动', defaultKey: 'Ctrl+Space' }

test('Control-Space can be recorded, displayed and read back without allowing Spotlight or bare Space', () => {
  const keyboard = { ctrlKey: true, altKey: false, metaKey: false, shiftKey: false, code: 'Space' }
  assert.equal(chord(keyboard), 'Ctrl+Space')
  assert.equal(formatKey(chord(keyboard)), '⌃空格')
  assert.equal(chord({ ...keyboard, ctrlKey: false, metaKey: true }), '')
  assert.equal(chord({ ...keyboard, ctrlKey: false }), '')
  const saved = readPreferences(JSON.stringify({ keys: { launcher: chord(keyboard), duplicate: 'Ctrl+Space', reserved: 'Cmd+Space' } }))
  assert.deepEqual(saved.keys, { launcher: 'Ctrl+Space' })
})

test('native defaults do not overwrite previous choices, conflicts, or an explicit clear', () => {
  const commands = [launcher]
  const fresh = readPreferences(null)
  fillDefaultKeys(fresh, commands)
  assert.equal(fresh.keys.launcher, 'Ctrl+Space')
  assert.equal(formatKey(fresh.keys.launcher), '⌃空格')
  for (const state of [{ keys: { launcher: 'Alt+Cmd+L' } }, { keys: { toggle: 'Ctrl+Space' } }, { keys: {}, unbound: ['launcher'] }]) {
    const prefs = readPreferences(JSON.stringify(state))
    fillDefaultKeys(prefs, commands)
    assert.deepEqual(prefs.keys, state.keys)
    const restored = readPreferences(JSON.stringify(prefs))
    fillDefaultKeys(restored, commands)
    assert.deepEqual(restored.keys, state.keys)
  }
})

test('upgrade the old launcher default once per account and allow restoring that chord explicitly', () => {
  const old = { launcher: 'Ctrl+Cmd+Space', capture: 'Ctrl+A' }
  const prefs = readPreferences(JSON.stringify({ keys: old }))
  fillDefaultKeys(prefs, [{ ...launcher, defaultKey: old.launcher }])
  assert.equal(prefs.shortcutVersion, undefined)
  assert.deepEqual(fillDefaultKeys(prefs, [launcher]), { id: 'launcher', old: old.launcher })
  assert.deepEqual(prefs.keys, { ...old, launcher: 'Ctrl+Space' })
  prefs.keys.launcher = old.launcher
  const restored = readPreferences(JSON.stringify(prefs))
  assert.equal(fillDefaultKeys(restored, [launcher]), undefined)
  assert.deepEqual(restored.keys, old)
  const other = readPreferences(JSON.stringify({ keys: old }))
  fillDefaultKeys(other, [launcher])
  assert.equal(other.keys.launcher, 'Ctrl+Space')
  const occupied = { ...old, toggle: 'Ctrl+Space' }
  const conflict = readPreferences(JSON.stringify({ keys: occupied }))
  assert.equal(fillDefaultKeys(conflict, [launcher]), undefined)
  assert.deepEqual(conflict.keys, occupied)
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
  const commands = [screenshot, launcher]
  const prefs = readPreferences(null)
  fillDefaultKeys(prefs, commands)
  assert.deepEqual(prefs.keys, { capture: 'Ctrl+Cmd+X', launcher: 'Ctrl+Space' })
  assert.equal(formatKey(prefs.keys.capture), '⌃⌘X')
  assert.equal(visibleEntry(screenshot, menuOptions({ apps: false, actions: false })), true)
  for (const state of [{ keys: { menu: 'Ctrl+Cmd+X' } }, { unbound: ['capture'] }]) {
    const saved = readPreferences(JSON.stringify(state))
    fillDefaultKeys(saved, commands)
    assert.equal(saved.keys.capture, undefined)
  }
})
