import type { Block, Board, Bounds, Link, Paper, Point, Shape } from '@t-box/whiteboard-contracts'
import { BoardError, validateBoard, validateTree } from '@t-box/whiteboard-contracts'

export type Fragment = Pick<Board, 'blocks' | 'links'>
export type Tool = 'select' | 'hand' | 'erase' | 'connect' | Shape
export type Direction = 'left' | 'right' | 'up' | 'down'
export const palette = [
  '#24515a',
  '#087e72',
  '#2378cf',
  '#8854c8',
  '#dd5650',
  '#de870e',
  '#31343c',
  '#ffffff',
]
export const fills = ['none', '#ffffff', '#d7f5ef', '#ddecff', '#ebe3ff', '#ffe5df', '#ffefaf', '#263846']
export const backgrounds = [
  '#ffffff',
  '#f5f9fa',
  '#faf6ec',
  '#fff5d9',
  '#e5f3ec',
  '#dcecff',
  '#202832',
  '#111823',
]
export const isStroke = (kind: Shape) => ['pen', 'marker', 'line', 'arrow'].includes(kind)
export const isLabel = (b: Block) => !isStroke(b.kind) && b.kind !== 'image'
export const uuid = () => crypto.randomUUID()
export const id = () => uuid().replace(/-/g, '').slice(0, 16)
export const copy = <T>(data: T): T => JSON.parse(JSON.stringify(data))
export function emptyBoard(title = '未命名画板', background = '#ffffff', paper: Paper = 'plain'): Board {
  return { format: 1, id: uuid(), title, background, paper, blocks: [], links: [] }
}
export function block(
  kind: Shape,
  x: number,
  y: number,
  w = 156,
  h = 68,
  text = '',
  extra: Partial<Block> = {},
): Block {
  const preset: Partial<Block> =
    kind === 'note'
      ? { fill: '#ffefaf', color: '#6a4b21', weight: 1, align: 'left' }
      : kind === 'text'
        ? { fill: 'none', weight: 1, size: 20 }
        : kind === 'frame'
          ? { fill: '#f5f9fa', color: '#95b1b5', weight: 1, size: 16, bold: true }
          : isStroke(kind)
            ? { fill: 'none', weight: kind === 'marker' ? 18 : 3 }
            : {}
  return {
    id: id(),
    kind,
    x,
    y,
    w,
    h,
    color: palette[0],
    fill: '#ffffff',
    weight: 2,
    size: 16,
    text,
    ...preset,
    ...extra,
  }
}
export function link(from: string, to: string, text = '', extra: Partial<Link> = {}): Link {
  return { id: id(), from, to, text, color: '#59777e', style: 'elbow', ...extra }
}
export function branch(doc: Fragment, roots: Iterable<string>) {
  const selected = new Set(roots)
  const children = new Map<string, string[]>()
  for (const e of doc.links) {
    if (e.tree) {
      const group = children.get(e.from) ?? []
      group.push(e.to)
      children.set(e.from, group)
    }
  }
  for (const key of selected) {
    for (const child of children.get(key) ?? []) {
      selected.add(child)
    }
  }
  return selected
}
export function visible(doc: Fragment): Fragment {
  const roots = new Set(doc.blocks.filter((b) => b.collapsed).map((b) => b.id))
  if (!roots.size) {
    return doc
  }
  const hidden = branch(
    doc,
    doc.links.filter((e) => e.tree && roots.has(e.from)).map((e) => e.to),
  )
  return {
    blocks: doc.blocks.filter((b) => !hidden.has(b.id)),
    links: doc.links.filter((e) => !hidden.has(e.from) && !hidden.has(e.to)),
  }
}
export function extendSelection(doc: Fragment, ids: Iterable<string>, children = true) {
  const result = new Set(ids)
  const groups = new Set(doc.blocks.filter((b) => result.has(b.id) && b.group).map((b) => b.group))
  for (const b of doc.blocks) {
    if (b.group && groups.has(b.group)) {
      result.add(b.id)
    }
  }
  for (const b of doc.blocks) {
    if (b.container && result.has(b.container)) {
      result.add(b.id)
    }
  }
  return children ? branch(doc, result) : result
}
export function fragment(doc: Fragment, ids: Iterable<string>): Fragment {
  const keys = extendSelection(doc, ids)
  return {
    blocks: doc.blocks
      .filter((b) => keys.has(b.id))
      .map((b) => (b.container && !keys.has(b.container) ? { ...b, container: undefined } : b)),
    links: doc.links.filter((e) => keys.has(e.from) && keys.has(e.to)),
  }
}
export function translate(doc: Fragment, move: Point) {
  for (const b of doc.blocks) {
    b.x += move.x
    b.y += move.y
  }
  return doc
}
export function duplicate(source: Fragment): Fragment {
  const keys = new Map(source.blocks.map((b) => [b.id, id()]))
  const groups = new Map<string, string>()
  const blocks = copy(source.blocks).map((b) => {
    if (b.group && !groups.has(b.group)) {
      groups.set(b.group, id())
    }
    return {
      ...b,
      id: keys.get(b.id)!,
      group: b.group ? groups.get(b.group) : undefined,
      container: b.container ? keys.get(b.container) : undefined,
    }
  })
  const links = source.links.map((e) => ({ ...e, id: id(), from: keys.get(e.from)!, to: keys.get(e.to)! }))
  return { blocks, links }
}
export function insert(doc: Fragment, next: Fragment) {
  doc.blocks = [
    ...next.blocks.filter((b) => b.kind === 'frame'),
    ...doc.blocks,
    ...next.blocks.filter((b) => b.kind !== 'frame'),
  ]
  doc.links.push(...next.links)
}
export function remove(doc: Fragment, ids: Iterable<string>) {
  const keys = new Set(ids)
  const locked = new Set(doc.blocks.filter((b) => b.locked).map((b) => b.id))
  for (const key of locked) {
    keys.delete(key)
  }
  doc.blocks = doc.blocks.filter((b) => !keys.has(b.id))
  for (const b of doc.blocks) {
    if (b.container && keys.has(b.container)) {
      delete b.container
    }
  }
  doc.links = doc.links.filter((e) => !keys.has(e.id) && !keys.has(e.from) && !keys.has(e.to))
}
export function reparent(doc: Fragment, child: string, parent: string) {
  const edges = doc.links.filter((e) => e.tree && e.to !== child)
  const next = link(parent, child, '', { tree: true, style: 'curve' })
  validateTree([...edges, next])
  doc.links = doc.links.filter((e) => !e.tree || e.to !== child)
  doc.links.push(next)
  const node = doc.blocks.find((b) => b.id === parent)
  if (node) {
    node.collapsed = false
  }
}
function clearPosition(doc: Fragment, node: Block, horizontal: boolean) {
  const free = (b: Bounds) => !doc.blocks.some((a) =>
    a.kind !== 'frame' && a.x < b.x + b.w + 12 && a.x + a.w + 12 > b.x &&
    a.y < b.y + b.h + 12 && a.y + a.h + 12 > b.y)
  const { x, y } = node
  for (let i = 1; !free(node) && i <= doc.blocks.length * 2 + 10; i++) {
    const shift = (i % 2 ? 1 : -1) * Math.ceil(i / 2)
    if (horizontal) {
      node.y = y + shift * (node.h + 30)
    } else {
      node.x = x + shift * (node.w + 36)
    }
  }
  assignFrame(doc, node)
}
export function splitLink(doc: Fragment, edge: Link, at: Point) {
  const old = doc.links.find((e) => e.id === edge.id)
  const start = doc.blocks.find((b) => b.id === old?.from)
  const end = doc.blocks.find((b) => b.id === old?.to)
  if (!old || !start || !end || old.sequence !== undefined) {
    throw BoardError.BOARD_INVALID()
  }
  const next = block('rect', at.x - 64, at.y - 25, 128, 50, '新增步骤', { fill: '#e3f6f3', color: '#1e9387' })
  clearPosition(doc, next, Math.abs(start.x - end.x) >= Math.abs(start.y - end.y))
  doc.blocks.push(next)
  old.to = next.id
  doc.links.push({ ...old, id: id(), text: '', from: next.id, to: end.id })
  return next.id
}
export function addRelated(doc: Fragment, parent: Block, direction: Direction, tree: boolean) {
  const horizontal = direction === 'left' || direction === 'right'
  const count = doc.links.filter((e) => e.from === parent.id && !!e.tree === tree).length
  const w = 148
  const h = 58
  const x = parent.x + (horizontal ? (direction === 'right' ? parent.w + 76 : -w - 76) : (parent.w - w) / 2)
  const y = parent.y + (horizontal ? (parent.h - h) / 2 : direction === 'down' ? parent.h + 72 : -h - 72)
  const next = block('rect', x, y, w, h, tree ? '新主题' : '新步骤', { color: '#148e81', fill: '#def5ef' })
  clearPosition(doc, next, horizontal)
  parent.collapsed = false
  doc.blocks.push(next)
  doc.links.push(
    link(
      parent.id,
      next.id,
      parent.kind === 'diamond' && count < 2 ? ['是', '否'][count] : '',
      tree ? { tree: true, style: 'curve' } : {},
    ),
  )
  return next.id
}
export function assignFrame(doc: Fragment, b: Block) {
  if (b.kind === 'frame') {
    return
  }
  const x = b.x + b.w / 2
  const y = b.y + b.h / 2
  const frame = [...doc.blocks]
    .reverse()
    .find((f) => f.kind === 'frame' && x >= f.x && x <= f.x + f.w && y >= f.y && y <= f.y + f.h)
  if (frame) {
    b.container = frame.id
  } else {
    delete b.container
  }
}
export function immutable(doc: Board): Board {
  // Strip optional undefined fields before passing through an isolated bridge.
  return validateBoard(copy(doc))
}
