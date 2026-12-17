import assert from 'node:assert/strict'
import { test } from 'node:test'
import { constrainWindow, resizeWindow, windowBounds } from '../src/core/desktop/windows/geometry'
import { createWindowWorkspace } from '../src/core/desktop/windows/windowWorkspace'

test('window activation, minimization and account reset preserve only the appropriate state', () => {
  const workspace = createWindowWorkspace()
  const calendar = workspace.enter({ appId: 'calendar' }, 1)
  const ledger = workspace.enter({ appId: 'ledger', params: { ledgerId: 'test' } }, 2)
  ledger.layout = 'left'
  assert.equal(workspace.activeWindow.value, ledger)
  workspace.hide(ledger)
  assert.equal(workspace.latestVisible(), calendar)
  assert.equal(workspace.windows.value.length, 2)
  assert.equal(workspace.enter(ledger.destination, 3), ledger)
  assert.equal(ledger.revision, 2)
  assert.equal(ledger.layout, 'left')
  assert.ok(ledger.order > calendar.order)
  workspace.enter({ appId: 'ledger' }, 4)
  assert.equal(ledger.revision, 4)
  assert.deepEqual(ledger.destination, { appId: 'ledger' })
  workspace.reset()
  assert.equal(workspace.activeWindow.value, undefined)
  assert.deepEqual(workspace.windows.value, [])
  assert.notEqual(workspace.enter(ledger.destination, 5).id, ledger.id)
})

test('a constrained workspace keeps controls visible and restores ordinary bounds after snapping', () => {
  const item = createWindowWorkspace().enter({ appId: 'ledger' }, 1)
  item.normal = { x: 218, y: 26, width: 560, height: 440 }
  const left = { width: 361, height: 300 }
  assert.deepEqual(windowBounds(item, left), { x: 0, y: 0, width: 361, height: 300 })
  item.layout = 'right'
  assert.deepEqual(windowBounds(item, left), { x: 180, y: 0, width: 181, height: 300 })
  item.layout = 'normal'
  const large = { width: 1100, height: 700 }
  assert.deepEqual(windowBounds(item, large), item.normal)
  const resized = resizeWindow(item.normal, large, 'nw', 410, -80)
  assert.equal(resized.x + resized.width, item.normal.x + item.normal.width)
  assert.equal(resized.y + resized.height, item.normal.y + item.normal.height)
  assert.deepEqual(resized, constrainWindow(resized, large))
})

test('an explicit host handoff can notify an already open background application', () => {
  const workspace = createWindowWorkspace()
  const destination = { appId: 'notes', params: { incomingShare: '1' } }
  const target = workspace.enter(destination, 1)
  workspace.enter({ appId: 'calendar' }, 2)
  assert.equal(workspace.enter(destination, 3, true), target)
  assert.equal(target.revision, 3)
  assert.equal(workspace.windows.value.length, 2)
})

test('windows of the same application navigate and close independently', () => {
  const workspace = createWindowWorkspace()
  const a = workspace.enter({ appId: 'notes', params: { noteId: 'a' } }, 1)
  const b = workspace.enter({ appId: 'notes', params: { noteId: 'b' } }, 2, false, 'notes-window-b', '文档 B')
  workspace.enter({ appId: 'notes', params: { noteId: 'c' } }, 3, false, b.key)
  assert.equal(a.destination.params?.noteId, 'a')
  assert.equal(b.destination.params?.noteId, 'c')
  workspace.hide(b)
  assert.equal(workspace.latestVisible(), a)
  assert.equal(workspace.enter(a.destination, 4), a)
  workspace.remove(b)
  assert.deepEqual(workspace.windows.value, [a])
  assert.equal(workspace.activeWindow.value, a)
})

test('free dragging may cross three edges but keeps the title bar reachable', () => {
  const space = { width: 1000, height: 700 }
  const item = createWindowWorkspace().enter({ appId: 'notes' }, 1)
  item.placedIn = space
  item.normal = { x: -900, y: -80, width: 600, height: 400 }
  assert.deepEqual(windowBounds(item, space), { x: -440, y: 0, width: 600, height: 400 })
  item.normal = { ...item.normal, x: 950, y: 780 }
  const edge = windowBounds(item, space)
  assert.deepEqual(edge, { x: 840, y: 664, width: 600, height: 400 })
  assert.deepEqual(resizeWindow(edge, space, 'se', 0, 0), edge)
  assert.deepEqual(windowBounds(item, { width: 800, height: 500 }), { x: 200, y: 100, width: 600, height: 400 })
})

test('moving a window keeps its instance and limits foreground fallback to the selected space', () => {
  const workspace = createWindowWorkspace()
  const first = workspace.enter({ appId: 'notes' }, 1)
  const second = workspace.enter({ appId: 'notes', params: { noteId: '2' } }, 2, false, 'second')
  second.layout = 'right'
  const space = workspace.createSpace()
  assert.equal(workspace.move(second, space), true)
  assert.equal(workspace.activeWindow.value, undefined)
  assert.equal(workspace.latestVisible(), first)
  assert.equal(workspace.removeEmptySpace(space), false)
  assert.equal(workspace.selectSpace(space), true)
  assert.equal(workspace.latestVisible(), second)
  workspace.hide(second)
  assert.equal(workspace.latestVisible(), undefined)
  assert.equal(workspace.move(first, 999), false)
  assert.equal(workspace.enter(second.destination, 3, false, second.key), second)
  assert.equal(second.layout, 'right')
  assert.equal(second.revision, 2)
  workspace.remove(second)
  assert.equal(workspace.removeEmptySpace(space), true)
  assert.equal(workspace.currentSpace.value, 1)
  assert.equal(workspace.move(second, 1), false)
  workspace.createSpace()
  workspace.reset()
  assert.deepEqual(workspace.spaces.value, [1])
  assert.equal(workspace.removeEmptySpace(1), false)
})
