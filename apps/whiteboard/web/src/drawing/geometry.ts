import type { Block, Bounds, Link, Point } from '@t-box/whiteboard-contracts'
import type { Fragment } from './document'

export const center = (b: Bounds) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 })
export const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n))
export const round = (v: number) => Math.round(v * 100) / 100
export const between = (a: Point, b: Point): Bounds => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  w: Math.max(0.1, Math.abs(a.x - b.x)),
  h: Math.max(0.1, Math.abs(a.y - b.y)),
})
export const intersects = (a: Bounds, b: Bounds) =>
  a.x + a.w >= b.x && a.x <= b.x + b.w && a.y + a.h >= b.y && a.y <= b.y + b.h
export const hit = (b: Bounds, p: Point, pad = 0) =>
  p.x >= b.x - pad && p.x <= b.x + b.w + pad && p.y >= b.y - pad && p.y <= b.y + b.h + pad
export const expand = (b: Bounds, p: number) => ({ x: b.x - p, y: b.y - p, w: b.w + 2 * p, h: b.h + 2 * p })
export function union(items: Bounds[]): Bounds {
  if (!items.length) {
    return { x: -240, y: -155, w: 480, h: 310 }
  }
  let x = Infinity
  let y = Infinity
  let r = -Infinity
  let b = -Infinity
  for (const item of items) {
    x = Math.min(x, item.x)
    y = Math.min(y, item.y)
    r = Math.max(r, item.x + item.w)
    b = Math.max(b, item.y + item.h)
  }
  return { x, y, w: Math.max(0.1, r - x), h: Math.max(0.1, b - y) }
}
export function rotated(block: Block): Bounds {
  const cos = Math.abs(Math.cos(((block.rotation ?? 0) * Math.PI) / 180))
  const sin = Math.abs(Math.sin(((block.rotation ?? 0) * Math.PI) / 180))
  const w = block.w * cos + block.h * sin
  const h = block.w * sin + block.h * cos
  return { x: block.x + (block.w - w) / 2, y: block.y + (block.h - h) / 2, w, h }
}
export function inkPoints(points: Point[]) {
  const box = union(points.map((p) => ({ ...p, w: 0.01, h: 0.01 })))
  return { ...box, points: points.flatMap((p) => [round(p.x - box.x), round(p.y - box.y)]) }
}
export function resize(b: Block, from: Bounds, to: Bounds) {
  const sx = to.w / from.w
  const sy = to.h / from.h
  b.x = to.x + (b.x - from.x) * sx
  b.y = to.y + (b.y - from.y) * sy
  b.w = Math.max(0.01, b.w * sx)
  b.h = Math.max(0.01, b.h * sy)
  if (b.points) {
    b.points = b.points.map((v, i) => round(v * (i % 2 ? sy : sx)))
  }
}
export function anchor(b: Block, toward: Point) {
  const c = center(b)
  const theta = ((b.rotation ?? 0) * Math.PI) / 180
  const cos = Math.cos(theta)
  const sin = Math.sin(theta)
  const ox = toward.x - c.x
  const oy = toward.y - c.y
  const dx = ox * cos + oy * sin
  const dy = oy * cos - ox * sin
  const x = Math.abs(dx) / (b.w / 2)
  const y = Math.abs(dy) / (b.h / 2)
  const length = b.kind === 'ellipse' ? Math.hypot(x, y) : b.kind === 'diamond' ? x + y : Math.max(x, y)
  const scale = 1 / (length || 1)
  return { x: c.x + ox * scale, y: c.y + oy * scale }
}
const pt = (p: Point) => round(p.x) + ' ' + round(p.y)
export function head(end: Point, from: Point, size = 9) {
  const angle = Math.atan2(end.y - from.y, end.x - from.x)
  const tail = (a: number) => ({ x: end.x - size * Math.cos(a), y: end.y - size * Math.sin(a) })
  return 'M' + pt(tail(angle - 0.46)) + ' L' + pt(end) + ' L' + pt(tail(angle + 0.46))
}
export function edgeGeometry(a: Block, b: Block, e: Link, reverse = false, lane?: 'row' | 'column') {
  const c = center(a)
  const d = center(b)
  const self = a.id === b.id
  let start = anchor(a, d)
  let end = anchor(b, c)
  let before = start
  let mid = center(between(start, end))
  let path = ''
  let pad: Point[] = []
  if (e.sequence !== undefined) {
    const y = Math.max(a.y + a.h, b.y + b.h) + 58 + e.sequence * 76
    start = { x: c.x, y }
    end = { x: d.x, y }
    if (self) {
      end.y += 28
      before = { x: start.x + 60, y: end.y }
      mid = { x: start.x + 60, y: y - 15 }
      path = 'M' + pt(start) + ' h60 v28 H' + end.x
      pad = [before]
    } else {
      before = start
      mid = { x: (c.x + d.x) / 2, y: y - 16 }
      path = 'M' + pt(start) + ' L' + pt(end)
    }
  } else if (self || Math.hypot(d.x - c.x, d.y - c.y) < 1) {
    start = { x: a.x + a.w, y: c.y }
    end = { x: c.x, y: a.y }
    before = { x: end.x, y: a.y - 42 }
    mid = { x: start.x + 36, y: a.y - 42 }
    path = 'M' + pt(start) + ' H' + mid.x + ' V' + mid.y + ' H' + end.x + ' V' + end.y
    pad = [mid]
  } else if (
    lane &&
    e.style === 'elbow' &&
    !reverse &&
    (lane === 'row' ? Math.abs(c.x - d.x) > (a.w + b.w) / 2 + 16 : Math.abs(c.y - d.y) > (a.h + b.h) / 2 + 16)
  ) {
    const along = lane === 'row'
    start = anchor(a, along ? { x: d.x, y: c.y } : { x: c.x, y: d.y })
    end = anchor(b, along ? { x: c.x, y: d.y } : { x: d.x, y: c.y })
    const pivot = center(between(start, end))
    const first = along ? { x: pivot.x, y: start.y } : { x: start.x, y: pivot.y }
    before = along ? { x: pivot.x, y: end.y } : { x: end.x, y: pivot.y }
    mid = along
      ? { x: pivot.x, y: start.y + (end.y - start.y) * 0.65 }
      : { x: start.x + (end.x - start.x) * 0.65, y: pivot.y }
    path = 'M' + pt(start) + ' L' + pt(first) + ' ' + pt(before) + ' ' + pt(end)
  } else if (reverse && e.style !== 'straight') {
    // A reverse transition gets its own bend. Otherwise the two arrows
    // (and their labels) would be drawn exactly on top of each other.
    const dx = d.x - c.x
    const dy = d.y - c.y
    const horizontal = Math.abs(dx) >= Math.abs(dy)
    if (lane === 'row' && Math.abs(dy) > (a.h + b.h) / 2 + 10) {
      start = anchor(a, { x: c.x, y: d.y })
      end = anchor(b, { x: d.x, y: c.y })
      mid = center(between(start, end))
      before = { x: end.x, y: mid.y }
      path = 'M' + pt(start) + ' V' + mid.y + ' H' + end.x + ' V' + end.y
    } else if (horizontal && Math.abs(dy) > a.h * 0.45) {
      start = anchor(a, { x: c.x, y: d.y })
      end = anchor(b, { x: c.x, y: d.y })
      before = { x: start.x, y: end.y }
      mid = { x: (start.x + end.x) / 2, y: end.y }
      path = 'M' + pt(start) + ' L' + pt(before) + ' ' + pt(end)
    } else if (!horizontal && Math.abs(dx) > a.w * 0.45) {
      start = anchor(a, { x: d.x, y: c.y })
      end = anchor(b, { x: d.x, y: c.y })
      before = { x: end.x, y: start.y }
      mid = { x: end.x, y: (start.y + end.y) / 2 }
      path = 'M' + pt(start) + ' L' + pt(before) + ' ' + pt(end)
    } else {
      const bend = horizontal ? Math.min(a.y, b.y) - 36 : Math.max(a.x + a.w, b.x + b.w) + 36
      start = anchor(a, horizontal ? { x: c.x, y: bend } : { x: bend, y: c.y })
      end = anchor(b, horizontal ? { x: d.x, y: bend } : { x: bend, y: d.y })
      const first = horizontal ? { x: start.x, y: bend } : { x: bend, y: start.y }
      before = horizontal ? { x: end.x, y: bend } : { x: bend, y: end.y }
      mid = center(between(first, before))
      pad = [first, before]
      path = 'M' + pt(start) + ' L' + pt(first) + ' ' + pt(before) + ' ' + pt(end)
    }
  } else if (e.style === 'straight') {
    path = 'M' + pt(start) + ' L' + pt(end)
  } else {
    const dx = d.x - c.x
    const dy = d.y - c.y
    const horizontal = Math.abs(dx) / (a.w + b.w) >= Math.abs(dy) / (a.h + b.h)
    if (horizontal) {
      start = anchor(a, { x: d.x, y: c.y })
      end = anchor(b, { x: c.x, y: d.y })
    } else {
      start = anchor(a, { x: c.x, y: d.y })
      end = anchor(b, { x: d.x, y: c.y })
    }
    mid = center(between(start, end))
    const first = horizontal ? { x: mid.x, y: start.y } : { x: start.x, y: mid.y }
    before = horizontal ? { x: mid.x, y: end.y } : { x: end.x, y: mid.y }
    path =
      'M' + pt(start) + (e.style === 'curve' ? ' C' : ' L') + pt(first) + ' ' + pt(before) + ' ' + pt(end)
  }
  const bounds = union([start, end, ...pad].map((p) => ({ ...p, w: 1, h: 1 })))
  return { start, end, mid, path, bounds, head: e.tree ? '' : head(end, before) }
}
export function routed(doc: Fragment) {
  const byId = new Map(doc.blocks.map((b) => [b.id, b]))
  const sent = new Set<string>()
  return doc.links.flatMap((e) => {
    const reverse = sent.has(e.to + '>' + e.from)
    sent.add(e.from + '>' + e.to)
    const a = byId.get(e.from)
    const b = byId.get(e.to)
    return a && b
      ? [{ e, ...edgeGeometry(a, b, e, reverse, a.container ? byId.get(a.container)?.lane : undefined) }]
      : []
  })
}
export function fullBounds(doc: Fragment) {
  const boxes = doc.blocks.map((b) => expand(rotated(b), b.weight / 2))
  for (const edge of routed(doc)) {
    boxes.push(expand(edge.bounds, 5))
    const w = Math.max(20, Math.min(200, edge.e.text.length * 14 + 18))
    if (edge.e.text) {
      boxes.push({ x: edge.mid.x - w / 2, y: edge.mid.y - 14, w, h: 28 })
    }
  }
  return union(boxes)
}
export function fit(box: Bounds, width: number, height: number, pad = 42) {
  const scale = clamp(Math.min((width - 2 * pad) / box.w, (height - 2 * pad) / box.h), 0.035, 1.4)
  const c = center(box)
  return { x: width / 2 - c.x * scale, y: height / 2 - c.y * scale, scale }
}
export function wrap(text: string, width: number, size: number) {
  const lines: string[] = []
  const limit = Math.max(1, width / size)
  for (const line of text.split('\n')) {
    let value = ''
    let used = 0
    for (const ch of line) {
      const unit = ch.charCodeAt(0) < 128 ? 0.57 : 1
      if (value && used + unit > limit) {
        lines.push(value)
        value = ''
        used = 0
      }
      value += ch
      used += unit
    }
    lines.push(value)
  }
  return lines
}
export function readable(color: string) {
  const value = Number.parseInt(color.slice(1), 16)
  return color !== 'none' &&
    (value >> 16) * 0.299 + ((value >> 8) & 255) * 0.587 + (value & 255) * 0.114 < 139
    ? '#ffffff'
    : '#203c43'
}
