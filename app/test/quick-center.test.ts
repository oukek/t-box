import type { ApplicationManifest } from '@t-box/app-contracts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { validQuickActions } from '@t-box/app-contracts'
import { chord, entries, formatKey, menuOptions, readPreferences, visibleEntry } from '../src/core/desktop/quick/model'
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
