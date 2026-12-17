import type { MarketEntry } from '@t-box/app-contracts'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { windowBounds } from '../src/core/desktop/windows/geometry'
import { bindRestoreWindows, invalidateWindowRestore, restoredWindowState, setWindowRestorePoint } from '../src/core/desktop/windows/restorePoints'
import { readWindowSession, snapshotWindows, windowBinding, windowSessionKey } from '../src/core/desktop/windows/windowSession'
import { createWindowWorkspace } from '../src/core/desktop/windows/windowWorkspace'

const entry = (generation = 1, grants = ['read', 'write'], subject = 'a') => ({
  installation: { appId: 'notes', status: 'active', releaseId: 'notes-1', generation, grants },
  release: { appId: 'notes', releaseId: 'notes-1' },
  localBinding: { subject },
} as MarketEntry)
const binding = () => windowBinding(entry())

test('restore only stable navigation fields for the owning window, preserving order, layout and minimization', () => {
  const workspace = createWindowWorkspace()
  const find = (key: string) => workspace.windows.value.find((item) => item.key === key)
  const unbind = bindRestoreWindows(find)
  try {
    const a = workspace.enter({ appId: 'notes', params: { token: 'secret' } }, 1)
    const b = workspace.enter({ appId: 'notes' }, 2, false, randomUUID(), 'private title')
    a.layout = 'left'
    workspace.hide(a)
    b.normal = { x: 1400, y: 800, width: 600, height: 420 }
    assert.equal(setWindowRestorePoint('notes', a.key, { noteId: 'first' }), true)
    assert.equal(setWindowRestorePoint('notes', b.key, { noteId: 'second' }, 'new title'), true)
    assert.equal(b.title, 'new title')
    assert.equal(setWindowRestorePoint('calendar', b.key, { noteId: 'other' }), false)
    for (const data of [{ incomingShare: '1' }, { token: 'secret' }, { noteId: 'a'.repeat(161) }, { text: {} }, ['not-an-object']]) {
      assert.equal(setWindowRestorePoint('notes', b.key, data), false)
    }
    const save = () => snapshotWindows(workspace.windows.value, b.key, binding)
    const raw = save()
    assert.doesNotMatch(raw, /secret|title|closeError/)
    const saved = readWindowSession(raw, binding)
    assert.equal(saved.activeKey, b.key)
    assert.deepEqual(saved.windows.map((row) => [row.params.noteId, row.display, row.layout]), [['first', 'minimized', 'left'], ['second', 'visible', 'normal']])
    assert.deepEqual(windowBounds({ ...saved.windows[1]!, id: 1 }, { width: 820, height: 600 }), { x: 220, y: 180, width: 600, height: 420 })
    invalidateWindowRestore('notes', b.key)
    assert.equal(readWindowSession(save(), binding).windows.length, 1)
    setWindowRestorePoint('notes', a.key, null)
    assert.equal(readWindowSession(save(), binding).windows.length, 0)
  } finally {
    unbind()
  }
})

test('ignore missing applications, changed grants, generations and account bindings, and malformed individual windows', () => {
  const workspace = createWindowWorkspace()
  workspace.enter({ appId: 'notes' }, 1)
  workspace.enter({ appId: 'time', params: { incomingShare: '1' } }, 2)
  const raw = snapshotWindows(workspace.windows.value, 'notes', binding)
  assert.equal(readWindowSession(raw, () => windowBinding(entry(1, ['write', 'read']))).windows.length, 1)
  for (const current of [undefined, entry(2), entry(1, ['read']), entry(1, ['read', 'write'], 'b')]) {
    assert.equal(readWindowSession(raw, () => windowBinding(current)).windows.length, 0)
  }
  const data = JSON.parse(raw)
  const row = data.windows[0]
  data.windows = [null, { ...row, normal: { width: -1 } }, { ...row, params: { incomingShare: '1' } }, row, row]
  assert.equal(readWindowSession(JSON.stringify(data), binding).windows.length, 1)
  assert.equal(readWindowSession('{', binding).windows.length, 0)
  assert.equal(readWindowSession('x'.repeat(256001), binding).windows.length, 0)
  assert.equal(new Set([windowSessionKey('web', 'pc'), windowSessionKey('web', 'pc', 'guest'), windowSessionKey('mac', 'pc'), windowSessionKey('web', 'mobile')]).size, 4)
})

test('fall back to the last visible window when the foreground app disappeared, but preserve an explicit desktop', () => {
  const workspace = createWindowWorkspace()
  workspace.enter({ appId: 'calendar' }, 1)
  workspace.enter({ appId: 'notes' }, 2)
  const remaining = (id: string) => id === 'calendar' ? binding() : undefined
  const restore = (active?: string) => readWindowSession(snapshotWindows(workspace.windows.value, active, binding), remaining)
  assert.equal(restore('notes').activeKey, 'calendar')
  assert.equal(restore().activeKey, undefined)
  workspace.hide(workspace.windows.value[0]!)
  assert.equal(restore('notes').activeKey, undefined)
})

test('restore empty spaces and avoid activating a different space after a window disappears', () => {
  const workspace = createWindowWorkspace()
  const item = workspace.enter({ appId: 'notes' }, 1)
  workspace.move(item, workspace.createSpace())
  const save = (key: string) => snapshotWindows([item], key, binding, [1, 2, 3], 1)
  const saved = readWindowSession(save(item.key), binding)
  assert.deepEqual(saved.spaces, [1, 2, 3])
  assert.equal(saved.currentSpace, 2)
  assert.equal(saved.windows[0]?.space, 2)
  assert.equal(readWindowSession(save('missing'), binding).activeKey, undefined)
  const legacy = JSON.parse(save(item.key))
  delete legacy.spaces
  delete legacy.windows[0].space
  assert.equal(readWindowSession(JSON.stringify(legacy), binding).windows[0]?.space, 1)
  legacy.spaces = [2, -3]
  assert.deepEqual(readWindowSession(JSON.stringify(legacy), binding).spaces, [1])
})

test('restore only explicitly checkpointed fields on the same installation, release and window', () => {
  const workspace = createWindowWorkspace()
  const first = workspace.enter({ appId: 'notes' }, 1)
  const second = workspace.enter({ appId: 'notes' }, 2, false, randomUUID())
  const unbind = bindRestoreWindows((key) => workspace.windows.value.find((item) => item.key === key))
  try {
    const fields = { input: '草稿 + 12', panel: 'select' }
    assert.equal(setWindowRestorePoint('notes', first.key, { noteId: 'a' }, undefined, fields, 'v1'), true)
    fields.input = 'changed'
    assert.equal(setWindowRestorePoint('notes', second.key, { noteId: 'b' }, undefined, { input: 'other' }, 'v1'), true)
    const raw = snapshotWindows(workspace.windows.value, second.key, binding)
    const saved = readWindowSession(raw, binding)
    assert.deepEqual(saved.windows[0]?.params, { noteId: 'a' })
    assert.deepEqual(saved.windows[0]?.checkpoint?.fields, { input: '草稿 + 12', panel: 'select' })
    assert.equal(readWindowSession(raw, () => windowBinding(entry(2))).windows.length, 0)
    assert.equal(readWindowSession(raw, () => windowBinding(entry(1, ['read']))).windows.length, 0)
    assert.equal(restoredWindowState('calendar', first.key, 'v1'), undefined)
    assert.equal(restoredWindowState('notes', first.key, 'v2'), undefined)
    assert.equal(restoredWindowState('notes', second.key, 'v1')?.input, 'other')
    for (const bad of [{ token: 'secret' }, { command: 'go' }, { value: [] }, { input: 'x'.repeat(32769) }]) {
      assert.equal(setWindowRestorePoint('notes', first.key, {}, undefined, bad, 'v1'), false)
    }
    invalidateWindowRestore('notes', first.key)
    assert.equal(first.restoreParams, null)
    assert.equal(setWindowRestorePoint('notes', first.key, { noteId: 'late' }), false)
    assert.equal(restoredWindowState('notes', first.key, 'v1'), undefined)
    workspace.remove(second)
    assert.equal(restoredWindowState('notes', second.key, 'v1'), undefined)
    assert.equal(readWindowSession(snapshotWindows(workspace.windows.value, undefined, binding), binding).windows.length, 0)
  } finally {
    unbind()
  }
})

test('a malformed checkpoint does not poison navigation or another window', () => {
  const workspace = createWindowWorkspace()
  workspace.enter({ appId: 'notes' }, 1)
  workspace.enter({ appId: 'calendar' }, 2)
  const data = JSON.parse(snapshotWindows(workspace.windows.value, 'calendar', binding))
  data.windows[0].checkpoint = { fields: { action: 'bad' }, releaseId: 'v1' }
  const restored = readWindowSession(JSON.stringify(data), binding)
  assert.equal(restored.windows.length, 2)
  assert.equal(restored.windows[0]?.checkpoint, undefined)
  assert.equal(restored.activeKey, 'calendar')
})
