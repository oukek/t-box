import assert from 'node:assert/strict'
import { test } from 'node:test'
import { commandsFor, createCommandScope } from '../src/core/commands/registry'

const search = { id: 'find', title: '搜索', shortcut: 'Mod+/' }
test('menu conflicts do not replace host or earlier shortcuts and invalid batches are atomic', () => {
  const calls: string[] = []
  const scope = createCommandScope('first', () => true, ({ id }) => calls.push(id), () => calls.push('global'))
  const commands = [search, { ...search, id: 'other' }, { ...search, id: 'host', shortcut: 'Mod+K' }]
  assert.deepEqual(scope.request('commands.register', { registrationId: 'a', commands }), [
    { id: 'other', reason: 'duplicate' },
    { id: 'host', reason: 'reserved' },
  ])
  assert.throws(() => scope.request('commands.register', { registrationId: 'b', commands: [{ ...search, id: 'next' }, search] }))
  assert.deepEqual(commandsFor('first').map((item) => item.shortcut), ['Mod+/', undefined, undefined])
  scope.request('commands.shortcut', { shortcut: 'Mod+/' })
  scope.request('commands.shortcut', { shortcut: 'Mod+K' })
  commandsFor('first')[1]!.execute()
  assert.deepEqual(calls, ['find', 'global', 'other'])
  scope.request('commands.unregister', { registrationId: 'a' })
  assert.equal(commandsFor('first').length, 0)
  scope.clear()
})
test('only the active owner dispatches and late cleanup cannot clear a reopened window', () => {
  let active = 'one'
  const calls: string[] = []
  function register(key: string, name: string) {
    const scope = createCommandScope(key, () => active === key, () => calls.push(name), () => calls.push('global'))
    assert.deepEqual(scope.request('commands.register', { registrationId: 'a', commands: [search] }), [])
    return scope
  }
  const one = register('one', 'first')
  const two = register('two', 'second')
  const stale = commandsFor('one')[0]!
  stale.execute()
  active = 'two'
  assert.equal(stale.execute(), false)
  one.request('commands.shortcut', { shortcut: 'Mod+K' })
  commandsFor('two')[0]!.execute()
  active = 'one'
  const next = register('one', 'reopened')
  assert.equal(stale.execute(), false)
  one.clear()
  commandsFor('one')[0]!.execute()
  next.clear()
  two.clear()
  assert.deepEqual(calls, ['first', 'second', 'reopened'])
})
