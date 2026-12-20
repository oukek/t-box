import type { Block, Diagram, DiagramNode, Link, Shape } from '@t-box/whiteboard-contracts'
import type { Fragment } from '../drawing/document'
import { validateDiagram, validateTree } from '@t-box/whiteboard-contracts'
import { block, link } from '../drawing/document'
import { fullBounds, wrap } from '../drawing/geometry'

const hues = [
  ['#087b70', '#def5ec'],
  ['#3b77c2', '#e3efff'],
  ['#b37613', '#fff2ca'],
  ['#8955c7', '#efe6ff'],
  ['#cb6252', '#ffebe5'],
  ['#387c94', '#e0f2f8'],
]
function node(n: DiagramNode, index: number, root: boolean, entity: boolean) {
  const shape: Shape =
    n.shape === 'decision'
      ? 'diamond'
      : n.shape === 'start' || n.shape === 'end'
        ? 'pill'
        : n.shape === 'data'
          ? 'database'
          : n.shape === 'note'
            ? 'note'
            : 'rect'
  const w = entity ? 214 : shape === 'diamond' ? 190 : 164
  const size = entity ? 14 : 16
  const lines = wrap(n.label, shape === 'diamond' ? w * 0.6 : w - 26, size).length
  const h = Math.max(
    shape === 'diamond' ? 96 : shape === 'database' ? 78 : 62,
    (lines * size * 1.35 + 24) * (shape === 'diamond' ? 1.6 : 1),
  )
  const [color, fill] = hues[shape === 'diamond' ? 2 : index % hues.length]
  return block(shape, 0, 0, w, h, n.label, {
    color: root ? '#087b70' : color,
    fill: root ? '#087b70' : fill,
    weight: 1.7,
    size,
    bold: root,
    align: entity ? 'left' : 'center',
  })
}

/** Use perpendicular subtree spans so sibling groups never overlap, including multiline nodes. */
export function treeLayout(nodes: Block[], edges: Link[], horizontal: boolean) {
  validateTree(edges)
  const map = new Map(nodes.map((n) => [n.id, n]))
  const children = new Map(nodes.map((n) => [n.id, [] as Block[]]))
  const childIds = new Set(edges.map((e) => e.to))
  for (const e of edges) {
    if (map.has(e.to)) {
      children.get(e.from)?.push(map.get(e.to)!)
    }
  }
  const roots = nodes.filter((b) => !childIds.has(b.id))
  const spans = new Map<string, number>()
  const depths: number[] = []
  function measure(b: Block, level: number): number {
    const kids = children.get(b.id)!
    depths[level] = Math.max(depths[level] ?? 0, horizontal ? b.w : b.h)
    const span = kids.reduce((sum, k) => sum + measure(k, level + 1), 0) + Math.max(0, kids.length - 1) * 26
    const total = Math.max(horizontal ? b.h : b.w, span)
    spans.set(b.id, total)
    return total
  }
  function place(b: Block, depth: number, start: number, level: number) {
    const span = spans.get(b.id)!
    const mid = start + span / 2
    b.x = horizontal ? depth : mid - b.w / 2
    b.y = horizontal ? mid - b.h / 2 : depth
    const kids = children.get(b.id)!
    const used = kids.reduce((sum, k) => sum + spans.get(k.id)!, 0) + Math.max(0, kids.length - 1) * 26
    let pos = start + (span - used) / 2
    for (const k of kids) {
      place(k, depth + depths[level] + (horizontal ? 74 : 68), pos, level + 1)
      pos += spans.get(k.id)! + 26
    }
  }
  roots.forEach((b) => measure(b, 0))
  let pos = 0
  for (const root of roots) {
    place(root, 0, pos, 0)
    pos += spans.get(root.id)! + 80
  }
}

/**
 * Longest paths in a DAG after removing DFS back edges for ranking only.
 * A business loop remains an ordinary editable edge in the returned drawing.
 */
function layers(nodes: Block[], edges: Link[]) {
  const children = new Map(nodes.map((n) => [n.id, [] as string[]]))
  const hasParent = new Set<string>()
  for (const e of edges) {
    if (children.has(e.to) && e.from !== e.to) {
      children.get(e.from)?.push(e.to)
      hasParent.add(e.to)
    }
  }
  const visiting = new Set<string>()
  const done = new Set<string>()
  const order: string[] = []
  const next = new Map<string, string[]>()
  function visit(id: string) {
    if (done.has(id)) {
      return
    }
    visiting.add(id)
    const valid: string[] = []
    for (const k of children.get(id) ?? []) {
      if (visiting.has(k)) {
        continue
      }
      visit(k)
      valid.push(k)
    }
    visiting.delete(id)
    done.add(id)
    next.set(id, valid)
    order.push(id)
  }
  for (const n of nodes) {
    if (!hasParent.has(n.id)) {
      visit(n.id)
    }
  }
  for (const n of nodes) {
    visit(n.id)
  }
  const ranks = new Map(nodes.map((n) => [n.id, 0]))
  for (const id of order.reverse()) {
    for (const k of next.get(id)!) {
      ranks.set(k, Math.max(ranks.get(k)!, ranks.get(id)! + 1))
    }
  }
  const rows: Block[][] = []
  for (const n of nodes) {
    (rows[ranks.get(n.id)!] ??= []).push(n)
  }
  return rows
}
export function layeredLayout(nodes: Block[], edges: Link[], horizontal = false) {
  const rows = layers(nodes, edges)
  const span = (n: Block) => (horizontal ? n.h : n.w)
  const depth = (n: Block) => (horizontal ? n.w : n.h)
  const width = (row: Block[]) => row.reduce((sum, n) => sum + span(n), 0) + Math.max(0, row.length - 1) * 50
  const max = Math.max(...rows.map(width))
  let pos = 0
  for (const row of rows) {
    let start = (max - width(row)) / 2
    const height = Math.max(...row.map(depth))
    for (const n of row) {
      const level = pos + (height - depth(n)) / 2
      n.x = horizontal ? level : start
      n.y = horizontal ? start : level
      start += span(n) + 50
    }
    pos += height + 76
  }
}
function swimlanes(d: Diagram, blocks: Block[], edges: Link[], horizontal: boolean) {
  const lanes = [...new Set(d.nodes.map((n) => n.lane!))]
  const byId = new Map(blocks.map((b, i) => [b.id, lanes.indexOf(d.nodes[i].lane!)]))
  const cross = Math.max(...blocks.map((b) => (horizontal ? b.h : b.w))) + (horizontal ? 42 : 52)
  const frames = lanes.map((title, i) =>
    block('frame', horizontal ? 0 : i * cross, horizontal ? i * cross : 0, cross - 8, cross - 8, title, {
      fill: ['#f0faf7', '#f0f6ff', '#fff8ea', '#f8f4ff'][i % 4],
      color: hues[i % hues.length][0],
      size: 18,
      lane: horizontal ? 'row' : 'column',
    }),
  )
  let position = horizontal ? 122 : 70
  for (const row of layers(blocks, edges)) {
    const offsets = frames.map(() => position)
    for (const b of row) {
      const lane = byId.get(b.id)!
      const frame = frames[lane]
      b.container = frame.id
      b.x = horizontal ? offsets[lane] : frame.x + (frame.w - b.w) / 2
      b.y = horizontal ? frame.y + (frame.h - b.h) / 2 : offsets[lane]
      offsets[lane] += (horizontal ? b.w : b.h) + 88
    }
    position = Math.max(...offsets)
  }
  for (const f of frames) {
    if (horizontal) {
      f.w = position - 62
    } else {
      f.h = position - 60
    }
  }
  blocks.unshift(...frames)
}
export function layout(raw: Diagram, horizontal = false): Fragment {
  const d = validateDiagram(raw)
  const tree = d.type === 'mind' || d.type === 'org'
  const inbound = new Set(d.edges.map((e) => e.to))
  const blocks = d.nodes.map((n, i) =>
    node(n, i, !inbound.has(n.id) && (tree || n.shape === 'start'), d.type === 'er'),
  )
  const keys = new Map(d.nodes.map((n, i) => [n.id, blocks[i].id]))
  const links = d.edges.map((e, i) =>
    link(keys.get(e.from)!, keys.get(e.to)!, e.label ?? '', {
      style:
        d.type === 'mind'
          ? 'curve'
          : ['network', 'timeline', 'sequence'].includes(d.type)
              ? 'straight'
              : 'elbow',
      ...(tree && { tree: true }),
      ...(d.type === 'sequence' && { sequence: i }),
    }),
  )
  if (tree) {
    treeLayout(blocks, links, d.type === 'mind' ? !horizontal : horizontal)
  } else if (d.type === 'swimlane') {
    swimlanes(d, blocks, links, horizontal)
  } else if (d.type === 'network') {
    const radius = Math.max(172, blocks.length * 38)
    blocks.forEach((b, i) => {
      const angle = ((i - 1) * Math.PI * 2) / Math.max(blocks.length - 1, 1) - Math.PI / 2
      b.x = (i ? radius * Math.cos(angle) : 0) - b.w / 2
      b.y = (i ? radius * Math.sin(angle) : 0) - b.h / 2
    })
  } else if (d.type === 'sequence' || d.type === 'timeline') {
    const height = Math.max(...blocks.map((b) => b.h))
    blocks.forEach((b, i) => {
      b.x = i * 250
      b.y = 0
      b.h = height
    })
    if (d.type === 'timeline' && !links.length) {
      for (let i = 1; i < blocks.length; i++) {
        links.push(link(blocks[i - 1].id, blocks[i].id, '', { style: 'straight' }))
      }
    }
  } else {
    layeredLayout(blocks, links, d.type === 'state' || d.type === 'er' ? !horizontal : horizontal)
  }
  return { blocks, links }
}

// Prefer the arrangement that leaves labels larger on the destination canvas.
// Compute candidates once. Toggling the preview reuses the exact same objects.
export function arrangements(diagram: Diagram, width: number, height: number): Fragment[] {
  const first = layout(diagram)
  if (diagram.nodes.length < 2 || ['sequence', 'network', 'timeline'].includes(diagram.type)) {
    return [first]
  }
  const second = layout(diagram, true)
  const scale = (fragment: Fragment) => {
    const box = fullBounds(fragment)
    return Math.min(width / (box.w + 32), height / (box.h + 32))
  }
  return scale(second) > scale(first) * 1.05 ? [second, first] : [first, second]
}
