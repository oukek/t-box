import assert from 'node:assert/strict'
import test from 'node:test'
import { filePanel, presentFileAction } from '../src/core/app-runtime/workspacePanel'

test('file panels cancel only their own pending operation on close or runtime revocation', async () => {
  const lifetime = new AbortController()
  const file = new File(['export bytes'], 'sample.txt', { type: 'text/plain' })
  const first = presentFileAction('files.present', { action: 'save', file }, '日历', lifetime.signal, () => {})
  const older = filePanel.value!
  older.finish(false)
  assert.equal(await first, false)
  assert.ok(older.signal.aborted)
  assert.throws(() => older.check(), { name: 'AbortError' })

  const second = presentFileAction('files.present', { action: 'share', file }, '备忘录', lifetime.signal, () => {})
  const current = filePanel.value!
  older.finish(true)
  assert.equal(filePanel.value, current)
  lifetime.abort()
  assert.equal(await second, false)
  assert.ok(current.signal.aborted)
  assert.equal(filePanel.value, undefined)
  assert.throws(() => presentFileAction('files.present', { action: 'save', file }, '日历', lifetime.signal, () => {}), { name: 'AbortError' })
})

test('clipboard cancellation distinguishes read from write and releases the panel for the next window', async () => {
  const first = new AbortController()
  const reading = presentFileAction('clipboard.access', { action: 'read' }, '备忘录', first.signal, () => {}, 'note')
  const previous = filePanel.value!
  first.abort()
  assert.equal(await reading, null)
  assert.equal(previous.signal.aborted, true)

  const second = new AbortController()
  const writing = presentFileAction('clipboard.access', { action: 'write', value: '计算结果' }, '计算器', second.signal, () => {}, 'calculator')
  previous.finish({ text: '过期结果' })
  assert.equal(filePanel.value?.windowKey, 'calculator')
  second.abort()
  assert.equal(await writing, false)
  assert.equal(filePanel.value, undefined)
})
