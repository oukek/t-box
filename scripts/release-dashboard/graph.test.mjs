import assert from 'node:assert/strict'
import { test } from 'node:test'
import { graphLevels } from './graph.js'

test('API-dependent application builds keep forward edges even when declared before the API', () => {
  const nodes = [
    { id: 'prepare', deps: [] },
    { id: 'todo', deps: ['api'] },
    { id: 'shop', deps: ['prepare'] },
    { id: 'api', deps: ['shop'] },
    { id: 'confirm', deps: ['todo', 'shop'] },
    { id: 'ios', deps: ['confirm'] },
  ]
  const levels = graphLevels(nodes)
  assert.deepEqual(nodes.map((n) => levels.get(n.id)), [0, 3, 1, 2, 4, 5])
  for (const node of nodes) {
    for (const dep of node.deps) {
      assert.ok(levels.get(dep) < levels.get(node.id))
    }
  }
  assert.deepEqual([...graphLevels([...nodes].reverse())].sort(), [...levels].sort())
  assert.equal(graphLevels([...nodes].reverse()).get('ios'), 5)
})

test('invalid dependencies fail explicitly instead of producing unnumbered columns', () => {
  assert.throws(() => graphLevels([{ id: 'a', deps: ['missing'] }]), /缺失或循环依赖/)
  assert.throws(() => graphLevels([{ id: 'a', deps: ['b'] }, { id: 'b', deps: ['a'] }]), /缺失或循环依赖/)
})
