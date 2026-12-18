import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compositionRegions, intersect, subtract } from '../src/core/desktop/compositor/regions'

const screen = { left: 0, top: 0, right: 100, bottom: 80 }

test('native content clips to viewport without moving its origin', () => {
  const box = { left: -12.5, top: 32, right: 82.5, bottom: 113 }
  assert.deepEqual(intersect(screen, box), { left: 0, top: 32, right: 82.5, bottom: 80 })
  assert.equal(intersect(screen, { ...box, top: 80 }), undefined)
  assert.deepEqual(subtract(screen, screen), [])
})

test('overlapping menu and higher window leave disjoint drawable and clickable areas', () => {
  const covers = [
    { left: 10, top: 20, right: 50, bottom: 60 },
    { left: 30, top: 0, right: 120, bottom: 40 },
  ]
  let pieces = [screen]
  for (const cover of covers) {
    pieces = pieces.flatMap((piece) => subtract(piece, cover))
  }
  for (const [index, piece] of pieces.entries()) {
    for (const other of [...covers, ...pieces.slice(index + 1)]) {
      assert.equal(intersect(piece, other), undefined)
    }
  }
  assert.equal(pieces.reduce((area, r) => area + (r.right - r.left) * (r.bottom - r.top), 0), 4000)
})

test('transparent grips leave paint intact, and native rounded covers use local coordinates', () => {
  const rect = { left: -10, top: 10, right: 90, bottom: 80 }
  const clip = intersect(rect, screen)!
  const dock = { left: 20, top: 60, right: 60, bottom: 90 }
  const edge = { left: 85, top: 10, right: 90, bottom: 80 }
  const result = compositionRegions(rect, clip, [{ bounds: dock, radius: 12 }], [edge])
  assert.deepEqual(result.visible, [[10, 0, 90, 70]])
  assert.deepEqual(result.rounded, [[30, 50, 40, 30, 12]])
  assert.deepEqual(result.grips, [[95, 0, 5, 70]])
  assert.ok(result.rectangular?.some(([x, , w]) => x! + w! === 100))
  assert.ok(result.pieces.every(([x, , w]) => x! + w! <= 95))
})
