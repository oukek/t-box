import type { Diagram } from '@t-box/whiteboard-contracts'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { diagramKinds, diagramSpec, parseDiagram, validateBoard, validateDiagram } from '@t-box/whiteboard-contracts'
import { shallowRef } from 'vue'
import { arrangements, layout } from '../src/diagram/layout'
import { examples, parseOutline } from '../src/diagram/parse'
import { makeTemplate, templateIds } from '../src/diagram/templates'
import { block, duplicate, emptyBoard, fragment, link, reparent, splitLink, translate, visible } from '../src/drawing/document'
import { createEditor } from '../src/drawing/editor'
import { fullBounds, intersects, routed } from '../src/drawing/geometry'
import { gestures } from '../src/drawing/gesture'
import { digestImage, packSource, unpackSource } from '../src/storage/media'

test('all gallery templates and public diagram kinds lay out in both orientations as editable boards', () => {
  assert.equal(new Set(templateIds).size, 18)
  assert.equal(diagramKinds.length, 10)
  for (const direction of [false, true]) {
    for (const id of templateIds) {
      const made = makeTemplate(id, direction)
      const board = validateBoard({ ...emptyBoard(), ...made })
      assert.ok(board.blocks.length, id)
      assert.ok(Object.values(fullBounds(board)).every(Number.isFinite), id)
      assert.ok(routed(board).every((edge) => Number.isFinite(edge.mid.x) && Number.isFinite(edge.mid.y)), id)
      assert.deepEqual(validateBoard(JSON.parse(JSON.stringify(board))), JSON.parse(JSON.stringify(board)))
    }
    for (const type of diagramKinds) {
      const input = parseOutline(examples[type], type)
      const drawing = layout(input, direction)
      assert.equal(drawing.blocks.filter((b) => !b.lane).length, input.nodes.length, type)
      assert.equal(drawing.links.length, input.edges.length, type)
      validateBoard({ ...emptyBoard(), ...drawing })
    }
  }
})

test('the published machine-readable format and embedded example follow the runtime contract', async () => {
  const read = async (name: string) => readFile(new URL('../../../../docs/' + name, import.meta.url), 'utf8')
  const spec = JSON.parse(await read('whiteboard-diagram-v1.schema.json'))
  assert.deepEqual(spec.properties.type.enum, [...diagramKinds])
  assert.deepEqual(spec.definitions.node.properties.shape.enum, [...diagramSpec.shapes])
  assert.equal(spec.properties.version.const, diagramSpec.version)
  assert.equal(spec.properties.nodes.maxItems, diagramSpec.maxNodes)
  assert.equal(spec.properties.edges.maxItems, diagramSpec.maxEdges)
  assert.equal(spec.definitions.node.properties.label.maxLength, diagramSpec.maxText)
  assert.equal(spec.definitions.edge.properties.label.maxLength, diagramSpec.maxLabel)
  const example = (await read('whiteboard-diagram.md')).split('```json')[1]!.split('```')[0]!
  assert.equal(parseDiagram(example, 'flow').nodes.length, 4)
})

test('swimlane JSON example, bracket syntax, repeated labels in different lanes and ordered messages', async () => {
  const sample = await readFile(new URL('../../../../docs/examples/whiteboard-swimlane.json', import.meta.url), 'utf8')
  const d = parseDiagram(sample, 'swimlane')
  const rendered = layout(d)
  assert.equal(rendered.blocks.filter((b) => b.lane).length, 3)
  assert.equal(rendered.blocks.filter((b) => b.container).length, 4)
  assert.equal(rendered.blocks.filter((b) => b.kind === 'diamond').length, 1)
  const outline = parseOutline('[客户]确认 -> 【商家】确认 → 支付：付款成功？ → |是| [客户]确认', 'swimlane')
  assert.equal(outline.nodes.length, 3)
  assert.equal(outline.edges[2].to, outline.nodes[0].id)
  assert.equal(outline.edges[2].label, '是')
  const sequence = parseOutline('A → B：同步\nA → B：同步\nB → A：已同步', 'sequence')
  assert.deepEqual(layout(sequence).links.map((e) => e.sequence), [0, 1, 2])
  assert.throws(() => parseOutline('没有泳道 -> B', 'swimlane'))
  assert.throws(() => parseOutline('A -> B', 'sequence'))
  assert.throws(() => parseOutline('A\nB', 'mind'))
})

test('rejects extra fields, invalid trees, missing endpoints, inconsistent kinds and unbounded output', () => {
  const d: Diagram = JSON.parse(JSON.stringify(diagramSpec.example))
  assert.deepEqual(parseDiagram('\x60\x60\x60json\n' + JSON.stringify(d) + '\n\x60\x60\x60'), d)
  for (const candidate of [
    { ...d, script: 'text' },
    { ...d, nodes: [...d.nodes, d.nodes[0]] },
    { ...d, nodes: d.nodes.map((n) => ({ ...n, x: 7 })) },
    { ...d, nodes: d.nodes.map((n) => ({ ...n, shape: 'html' })) },
    { ...d, nodes: d.nodes.map((n) => ({ ...n, label: '字'.repeat(121) })) },
    { ...d, nodes: d.nodes.map((n) => ({ ...n, id: '__proto__' })) },
    { ...d, nodes: Array.from({ length: 61 }, (_, i) => ({ id: 'n' + i, label: 'ok' })) },
    { ...d, edges: [{ from: 'n2', to: 'missing' }] },
    { ...d, edges: [...d.edges, d.edges[0]] },
    { ...d, type: 'mind', edges: [{ from: 'n1', to: 'n2' }, { from: 'n2', to: 'n1' }, { from: 'n3', to: 'n4' }] },
    { ...d, type: 'org', edges: [{ from: 'n1', to: 'n2' }, { from: 'n3', to: 'n2' }, { from: 'n3', to: 'n4' }] },
    { ...d, type: 'swimlane' },
    { ...d, type: 'sequence' },
  ]) {
    assert.throws(() => validateDiagram(candidate), { code: 'BOARD_FORMAT' })
  }
  assert.throws(() => parseDiagram(JSON.stringify(d), 'er'), { code: 'BOARD_FORMAT' })
  assert.throws(() => parseDiagram('a'.repeat(32001)), { code: 'BOARD_LIMIT' })
})

test('duplicating an entire lane replaces IDs and preserves the original members and attached links', () => {
  const f = makeTemplate('swimlane')
  const copy = duplicate(f)
  const ids = new Set(copy.blocks.map((b) => b.id))
  assert.ok(f.blocks.every((b) => !ids.has(b.id)))
  assert.ok(copy.links.every((e) => ids.has(e.from) && ids.has(e.to)))
  assert.ok(copy.blocks.every((b) => !b.container || ids.has(b.container)))
  const frame = f.blocks.find((b) => b.lane)!
  const members = fragment(f, [frame.id])
  assert.ok(members.blocks.some((b) => b.container === frame.id))
  const clone = duplicate(members)
  translate(clone, { x: 22, y: -12 })
  assert.equal(clone.blocks[0].x, frame.x + 22)
  assert.equal(clone.blocks[0].y, frame.y - 12)
  validateBoard({ ...emptyBoard(), ...clone })
})

test('splitting a short edge avoids overlapping the endpoints and keeps its condition on the first leg', () => {
  const a = block('rect', 0, 0)
  const b = block('rect', 168, 0)
  const edge = link(a.id, b.id, '同意')
  const f = { blocks: [a, b], links: [edge] }
  const id = splitLink(f, edge, { x: 162, y: 34 })
  const inserted = f.blocks.find((item) => item.id === id)!
  assert.ok(!intersects(inserted, a) && !intersects(inserted, b))
  assert.deepEqual(f.links.map((e) => [e.from, e.to, e.text]), [[a.id, id, '同意'], [id, b.id, '']])
  validateBoard({ ...emptyBoard(), ...f })
})

test('tree visibility, cycle prevention, duplicate without replacing clipboard and single undo per diagram', () => {
  const original = emptyBoard()
  const edits: string[] = []
  const ed = createEditor(original, (d) => edits.push(d.title), (m) => assert.fail(m))
  const placed = ed.place(makeTemplate('mind'), { x: 50, y: 30 }, '产品计划')!
  assert.deepEqual(edits, ['产品计划'])
  const root = placed.blocks[0]
  assert.throws(() => reparent(structuredClone(placed), root.id, placed.blocks.at(-1)!.id))
  ed.undo()
  assert.deepEqual(ed.doc.value, original)
  ed.undo(true)
  ed.select([root.id])
  ed.patch({ collapsed: true })
  assert.equal(visible(ed.doc.value).blocks.length, 1)
  ed.undo()
  assert.equal(visible(ed.doc.value).blocks.length, placed.blocks.length)
  ed.select([placed.blocks.at(-1)!.id])
  ed.copyItems()
  const copied = ed.model.value!.blocks[0].text
  ed.select([placed.blocks[2].id])
  ed.duplicateSelection()
  ed.pasteItems()
  assert.equal(ed.item.value!.text, copied)
  const count = ed.doc.value.blocks.length
  ed.select()
  ed.duplicateSelection()
  assert.equal(ed.doc.value.blocks.length, count)
})

test('native source round-trip rejects external, corrupt, extra or missing images and dangling frame references', async () => {
  const doc = { ...emptyBoard(), ...makeTemplate('flow') }
  const source = packSource(doc, {})
  assert.deepEqual((await unpackSource(await source.text())).board, JSON.parse(JSON.stringify(doc)))
  const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/e5kAAAAASUVORK5CYII='
  const hash = await digestImage(image)
  const withImage = { ...doc, blocks: [block('image', 0, 0, 100, 90, '', { asset: hash })], links: [] }
  assert.throws(() => packSource(withImage, {}), { code: 'BOARD_MISSING' })
  const bundle = (images: object) => JSON.stringify({ format: 'arkboard-1', board: withImage, images })
  for (const images of [{}, { [hash]: 'https://example.invalid/image' }, { [hash]: 'data:image/png;base64,iVBORw0KGgoA' }, { [hash]: image, extra: image }]) {
    await assert.rejects(unpackSource(bundle(images)), { code: 'BOARD_INVALID' })
  }
  for (const extra of [{ asset: 'file:///secret' }, { container: 'missing' }, { x: 1000001 }, { points: [1, 2] }]) {
    assert.throws(() => validateBoard({ ...withImage, blocks: [{ ...withImage.blocks[0], ...extra }] }), { code: 'BOARD_INVALID' })
  }
})

test('a fitted board stays inside the toolbars across rotation while a custom camera keeps its center', () => {
  const board = { ...emptyBoard(), ...layout(parseDiagram(JSON.stringify(diagramSpec.example))) }
  const editor = createEditor(board, () => {}, () => {})
  const host = shallowRef({ clientWidth: 834, clientHeight: 1080 } as HTMLElement)
  const viewer = gestures(editor, host, () => {})
  const { stage } = viewer
  viewer.measure(true)
  const vertical = stage.scale
  const bounds = fullBounds(board)
  function fits() {
    const min = viewer.screen({ x: bounds.x, y: bounds.y })
    const max = viewer.screen({ x: bounds.x + bounds.w, y: bounds.y + bounds.h })
    assert.ok(min.y >= (stage.width <= 540 ? 54 : 72))
    assert.ok(max.y <= stage.height - (stage.width <= 540 ? 74 : 54))
    assert.ok(min.x >= 0 && max.x <= stage.width)
  }
  const resize = (clientWidth: number, clientHeight: number) => {
    host.value = { clientWidth, clientHeight } as HTMLElement
    viewer.measure()
  }
  fits()
  resize(970, 375)
  assert.ok(stage.scale < vertical)
  fits()
  resize(396, 655)
  fits()
  resize(834, 1080)
  assert.equal(stage.scale, vertical)
  viewer.zoom(1.8, { x: 90, y: 120 })
  const center = () => viewer.world({ x: stage.width / 2, y: stage.height / 2 })
  const before = center()
  const scale = stage.scale
  resize(970, 375)
  assert.equal(stage.scale, scale)
  assert.ok(Math.hypot(center().x - before.x, center().y - before.y) < 0.001)
  viewer.fitAll()
  fits()
  stage.x += 75
  const afterPan = center()
  resize(834, 1080)
  assert.ok(Math.hypot(center().x - afterPan.x, center().y - afterPan.y) < 0.001)
})

test('the same diagram uses a legible arrangement for a quick panel and a portrait phone', () => {
  const d = parseDiagram(JSON.stringify(diagramSpec.example))
  for (const [w, h] of [[640, 238], [390, 620]]) {
    const [primary, alternative] = arrangements(d, w, h)
    const a = fullBounds(primary)
    const b = fullBounds(alternative)
    const scale = (box: { w: number, h: number }) => Math.min(w / (box.w + 32), h / (box.h + 32))
    assert.ok(scale(a) >= scale(b))
    // Judge direction by the first two node centers. A vertical flow can be
    // wider than it is tall when the final decision has parallel branches.
    const [start, decision] = primary.blocks
    const dx = decision.x + decision.w / 2 - (start.x + start.w / 2)
    const dy = decision.y + decision.h / 2 - (start.y + start.h / 2)
    if (w > h) {
      assert.ok(dx > 0 && Math.abs(dy) < 0.01)
    } else {
      assert.ok(dy > 0 && Math.abs(dx) < 0.01)
    }
    assert.equal(primary.blocks.length, d.nodes.length)
    assert.equal(primary.links.length, d.edges.length)
  }
  assert.equal(arrangements(parseOutline(examples.sequence, 'sequence'), 640, 238).length, 1)
})
