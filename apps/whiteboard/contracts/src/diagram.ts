import { BoardError } from './error-codes.js'
import { cleanText, fields, validateTree, validKey } from './model.js'

/** Portable semantic input. Geometry, IDs in the target document and styling are always owned by the editor. */
export const diagramKinds = [
  'flow',
  'mind',
  'org',
  'state',
  'architecture',
  'swimlane',
  'network',
  'sequence',
  'er',
  'timeline',
] as const
export type DiagramKind = (typeof diagramKinds)[number]
export const diagramNames: Record<DiagramKind, string> = {
  flow: '流程图',
  mind: '思维导图',
  org: '组织架构图',
  state: '状态图',
  architecture: '系统架构图',
  swimlane: '泳道图',
  network: '关系图',
  sequence: '时序图',
  er: '实体关系图',
  timeline: '时间线',
}
export const nodeShapes = ['step', 'decision', 'start', 'end', 'data', 'note'] as const
export interface DiagramNode {
  id: string
  label: string
  shape?: (typeof nodeShapes)[number]
  lane?: string
}
export interface DiagramEdge {
  from: string
  to: string
  label?: string
}
export interface Diagram {
  version: 1
  type: DiagramKind
  title: string
  nodes: DiagramNode[]
  edges: DiagramEdge[]
}
export const diagramSpec = {
  version: 1,
  types: diagramKinds,
  shapes: nodeShapes,
  maxNodes: 60,
  maxEdges: 100,
  maxText: 120,
  maxLabel: 40,
  maxLanes: 8,
  example: {
    version: 1,
    type: 'flow',
    title: '退款审核',
    nodes: [
      { id: 'n1', label: '提交申请', shape: 'start' },
      { id: 'n2', label: '符合条件？', shape: 'decision' },
      { id: 'n3', label: '原路退款', shape: 'end' },
      { id: 'n4', label: '补充材料', shape: 'step' },
    ],
    edges: [
      { from: 'n1', to: 'n2' },
      { from: 'n2', to: 'n3', label: '是' },
      { from: 'n2', to: 'n4', label: '否' },
      { from: 'n4', to: 'n1' },
    ],
  },
} as const
export function isKind(value: unknown): value is DiagramKind {
  return diagramKinds.includes(value as DiagramKind)
}
export function validateDiagram(value: unknown, requested?: DiagramKind): Diagram {
  const d = value as Diagram
  const fail = (message?: string): never => {
    throw BoardError.BOARD_FORMAT(message)
  }
  if (
    !fields(value, 'version type title nodes edges') ||
    d.version !== 1 ||
    !isKind(d.type) ||
    (requested && d.type !== requested) ||
    !cleanText(d.title, 80) ||
    !d.title.trim() ||
    /[\r\n]/.test(d.title) ||
    !Array.isArray(d.nodes) ||
    !d.nodes.length ||
    d.nodes.length > diagramSpec.maxNodes ||
    !Array.isArray(d.edges) ||
    d.edges.length > diagramSpec.maxEdges
  ) {
    fail()
  }
  const ids = new Set<string>()
  const lanes = new Set<string>()
  for (const n of d.nodes) {
    if (
      !fields(n, 'id label shape lane') ||
      !validKey(n.id) ||
      ids.has(n.id) ||
      !cleanText(n.label, diagramSpec.maxText) ||
      !n.label.trim() ||
      (n.shape !== undefined && !nodeShapes.includes(n.shape)) ||
      (n.lane !== undefined && (!cleanText(n.lane, 24) || !n.lane.trim())) ||
      (d.type === 'swimlane' && !n.lane)
    ) {
      fail('请检查节点编号、文字和所属泳道')
    }
    ids.add(n.id)
    if (n.lane) {
      lanes.add(n.lane)
    }
  }
  if (lanes.size > diagramSpec.maxLanes) {
    fail('最多支持 8 条泳道')
  }
  const edges = new Set<string>()
  for (const e of d.edges) {
    if (
      !fields(e, 'from to label') ||
      !ids.has(e.from) ||
      !ids.has(e.to) ||
      (e.label !== undefined && !cleanText(e.label, diagramSpec.maxLabel))
    ) {
      fail('连线必须指向已存在的节点')
    }
    const key = JSON.stringify([e.from, e.to, e.label ?? ''])
    if (d.type !== 'sequence' && edges.has(key)) {
      fail('请移除重复连线')
    }
    edges.add(key)
  }
  if (d.type === 'mind' || d.type === 'org') {
    if (d.edges.length !== d.nodes.length - 1) {
      fail('导图需要一个根主题，每个分支都要连接上级')
    }
    validateTree(d.edges)
  }
  if (
    d.type === 'sequence' &&
    (!d.edges.length || d.nodes.length > 12 || d.edges.some((e) => !e.label?.trim()))
  ) {
    fail('时序图需要参与者和带文字的消息')
  }
  if (d.nodes.length > 1 && !d.edges.length && !['network', 'timeline'].includes(d.type)) {
    fail('尚未连接任何节点')
  }
  return d
}
export function parseDiagram(raw: string, requested?: DiagramKind) {
  try {
    const content = raw
      .trim()
      .replace(/^\x60\x60\x60(?:json)?\s*/i, '')
      .replace(/\s*\x60\x60\x60$/, '')
    if (content.length > 32000) {
      throw BoardError.BOARD_LIMIT()
    }
    return validateDiagram(JSON.parse(content), requested)
  } catch (e) {
    if (e && typeof e === 'object' && 'code' in e) {
      throw e
    }
    throw BoardError.BOARD_FORMAT('请提供完整的方舟图形 JSON')
  }
}
