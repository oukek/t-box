import { BoardError } from './error-codes.js'

export const shapes = [
  'rect',
  'pill',
  'ellipse',
  'diamond',
  'triangle',
  'text',
  'note',
  'frame',
  'pen',
  'marker',
  'line',
  'arrow',
  'image',
  'database',
] as const
export type Shape = (typeof shapes)[number]
export type Paper = 'plain' | 'dots' | 'grid' | 'lines'
export interface Point {
  x: number
  y: number
}
export interface Bounds extends Point {
  w: number
  h: number
}
export interface Block extends Bounds {
  id: string
  kind: Shape
  text: string
  color: string
  fill: string
  weight: number
  size: number
  rotation?: number
  opacity?: number
  bold?: boolean
  align?: 'left' | 'center' | 'right'
  radius?: number
  container?: string
  lane?: 'row' | 'column'
  points?: number[]
  asset?: string
  locked?: boolean
  collapsed?: boolean
  dash?: boolean
  group?: string
}
export interface Link {
  id: string
  from: string
  to: string
  text: string
  style: 'straight' | 'elbow' | 'curve'
  color: string
  tree?: boolean
  sequence?: number
}
export interface Board {
  format: 1
  id: string
  title: string
  background: string
  paper: Paper
  blocks: Block[]
  links: Link[]
}
export interface BoardEntry {
  id: string
  title: string
  revision: number
  updated: string
  pinned: boolean
  deleted: boolean
  count: number
}
export interface BoardVersion {
  revision: number
  updated: string
  label: string
}
export const boardId = (s: unknown): s is string =>
  typeof s === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(s)
export const assetId = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s)
export const isColor = (s: unknown): s is string => typeof s === 'string' && /^#[a-f0-9]{6}$/i.test(s)
export function validKey(s: unknown): s is string {
  return typeof s === 'string' && /^[\w-]{1,48}$/.test(s) && !['__proto__', 'constructor', 'prototype'].includes(s)
}
export function fields(value: unknown, allowed: string): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).every((key) => allowed.split(' ').includes(key))
  )
}
export function cleanText(value: unknown, max: number): value is string {
  if (typeof value !== 'string' || value.length > max) {
    return false
  }
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code < 32 && code !== 9 && code !== 10 && code !== 13) {
      return false
    }
  }
  return true
}
const coord = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1_000_000
const bounded = (v: number, min: number, max: number) => Number.isFinite(v) && v >= min && v <= max
export function validateTree(edges: Pick<Link, 'from' | 'to'>[]) {
  const parents = new Map<string, string>()
  for (const { from, to } of edges) {
    if (parents.has(to)) {
      throw BoardError.BOARD_FORMAT('一个分支只能有一个上级')
    }
    parents.set(to, from)
  }
  for (const child of parents.keys()) {
    let p = child
    const seen = new Set<string>()
    while (parents.has(p)) {
      if (seen.has(p) || seen.size >= 128) {
        throw BoardError.BOARD_FORMAT('导图存在循环或层级过深')
      }
      seen.add(p)
      p = parents.get(p)!
    }
  }
}
export function validateBoard(value: unknown): Board {
  const doc = value as Board
  if (
    !fields(value, 'format id title background paper blocks links') ||
    doc.format !== 1 ||
    !boardId(doc.id) ||
    !cleanText(doc.title, 80) ||
    /[\r\n]/.test(doc.title) ||
    !doc.title.trim() ||
    !isColor(doc.background) ||
    !['plain', 'dots', 'grid', 'lines'].includes(doc.paper) ||
    !Array.isArray(doc.blocks) ||
    !Array.isArray(doc.links)
  ) {
    throw BoardError.BOARD_INVALID()
  }
  if (
    doc.blocks.length > 2000 ||
    doc.links.length > 3000 ||
    new TextEncoder().encode(JSON.stringify(doc)).byteLength > 850000
  ) {
    throw BoardError.BOARD_LIMIT()
  }
  const ids = new Set<string>()
  for (const b of doc.blocks) {
    if (
      !fields(
        b,
        'id kind x y w h rotation text color fill weight size points asset locked collapsed dash group opacity bold align radius container lane',
      ) ||
      !validKey(b.id) ||
      ids.has(b.id) ||
      !shapes.includes(b.kind) ||
      !coord(b.x) ||
      !coord(b.y) ||
      !bounded(b.w, 0.01, 100000) ||
      !bounded(b.h, 0.01, 100000) ||
      !cleanText(b.text, 4000) ||
      !isColor(b.color) ||
      (!isColor(b.fill) && b.fill !== 'none') ||
      !bounded(b.weight, 0.25, 80) ||
      !bounded(b.size, 8, 144) ||
      (b.rotation !== undefined && !bounded(b.rotation, -360, 360)) ||
      (b.group !== undefined && !validKey(b.group)) ||
      (b.opacity !== undefined && !bounded(b.opacity, 0.05, 1)) ||
      (b.radius !== undefined && !bounded(b.radius, 0, 1000)) ||
      (b.lane !== undefined && (b.kind !== 'frame' || !['row', 'column'].includes(b.lane))) ||
      (b.align !== undefined && !['left', 'center', 'right'].includes(b.align)) ||
      [b.dash, b.locked, b.collapsed, b.bold].some((v) => v !== undefined && typeof v !== 'boolean')
    ) {
      throw BoardError.BOARD_INVALID()
    }
    if (['line', 'arrow', 'pen', 'marker'].includes(b.kind)) {
      if (
        !Array.isArray(b.points) ||
        b.points.length < 4 ||
        b.points.length > 40000 ||
        b.points.length % 2 ||
        !b.points.every(coord)
      ) {
        throw BoardError.BOARD_INVALID()
      }
    } else if (b.points !== undefined) {
      throw BoardError.BOARD_INVALID()
    }
    if (b.kind === 'image' ? !assetId(b.asset) : b.asset !== undefined) {
      throw BoardError.BOARD_INVALID()
    }
    ids.add(b.id)
  }
  const frames = new Set(doc.blocks.filter((b) => b.kind === 'frame').map((b) => b.id))
  if (doc.blocks.some((b) => b.container !== undefined && (b.kind === 'frame' || !frames.has(b.container)))) {
    throw BoardError.BOARD_INVALID()
  }
  const edgeIds = new Set<string>()
  for (const e of doc.links) {
    if (
      !fields(e, 'id from to text color style tree sequence') ||
      !validKey(e.id) ||
      ids.has(e.id) ||
      edgeIds.has(e.id) ||
      !ids.has(e.from) ||
      !ids.has(e.to) ||
      !cleanText(e.text, 120) ||
      !isColor(e.color) ||
      !['straight', 'elbow', 'curve'].includes(e.style) ||
      (e.tree !== undefined && typeof e.tree !== 'boolean') ||
      (e.sequence !== undefined && (!Number.isInteger(e.sequence) || !bounded(e.sequence, 0, 499)))
    ) {
      throw BoardError.BOARD_INVALID('请检查连线和节点')
    }
    edgeIds.add(e.id)
  }
  validateTree(doc.links.filter((e) => e.tree))
  return doc
}
export function assetsOf(doc: Board) {
  return [...new Set(doc.blocks.flatMap((b) => (b.asset ? [b.asset] : [])))]
}
export function boardText(doc: Board) {
  return [doc.title, ...doc.blocks.map((b) => b.text), ...doc.links.map((e) => e.text)]
    .join(' ')
    .slice(0, 12000)
}
