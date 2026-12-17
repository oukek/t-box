import assert from 'node:assert/strict'
import test from 'node:test'
import { createSettingsScope, settingsFor } from '../src/core/settings/registry'

const entry = { id: 'reminders', title: '提醒设置' }
const batch = { registrationId: 'one', entries: [entry] }
const windows = [
  { appId: 'calendar', key: 'first', order: 2 },
  { appId: 'calendar', key: 'second', order: 3 },
  { appId: 'time', key: 'third', order: 1 },
]

test('settings reject duplicates and forged destinations without partially changing registration', () => {
  const scope = createSettingsScope('calendar', 'first', () => true, () => {})
  scope.request('settings.register', batch)
  for (const entries of [
    [{ ...entry, id: 'new' }, entry],
    [{ ...entry, id: 'new', url: 'https://example.com' }],
    [{ ...entry, id: 'new', title: '   ' }],
    [{ ...entry, id: 'new', appId: 'time' }],
    Array.from({ length: 16 }, (_, id) => ({ ...entry, id: String(id) })),
  ]) {
    assert.throws(() => scope.request('settings.register', { registrationId: 'two', entries }), { code: 'INVALID_ARGUMENTS' })
  }
  assert.deepEqual(settingsFor(windows)[0]?.rows.map((row) => row.entry.id), ['reminders'])
  scope.request('settings.unregister', { registrationId: 'one' })
  assert.deepEqual(settingsFor(windows), [])
})

test('settings deduplicate per app, prefer active then recent windows and ignore stale callbacks', () => {
  const calls: string[] = []
  let active = 'first'
  const scopes = windows.map(({ appId, key }) => {
    const scope = createSettingsScope(appId, key, () => active === key, () => calls.push(key))
    scope.request('settings.register', batch)
    return scope
  })
  const rows = () => settingsFor(windows, active).find((row) => row.appId === 'calendar')!.rows
  assert.equal(settingsFor(windows).length, 2)
  assert.equal(rows().length, 1)
  const old = rows()[0]!.entry
  assert.equal(old.open(), true)
  active = 'third'
  assert.equal(old.open(), false)
  assert.equal(rows()[0]!.item.key, 'second')
  scopes[1]!.clear()
  assert.equal(rows()[0]!.item.key, 'first')
  active = 'first'
  const replacement = createSettingsScope('calendar', 'first', () => true, () => calls.push('new'))
  replacement.request('settings.register', batch)
  scopes[0]!.clear()
  assert.equal(old.open(), false)
  assert.equal(rows()[0]!.entry.open(), true)
  assert.deepEqual(calls, ['first', 'new'])
  replacement.clear()
  scopes[2]!.clear()
})
