import type { DiagramKind } from '@t-box/whiteboard-contracts'
import type { Fragment } from '../drawing/document'
import { diagramKinds, diagramNames, isKind } from '@t-box/whiteboard-contracts'
import { block, link } from '../drawing/document'
import { layout } from './layout'
import { examples, parseOutline } from './parse'

export const scenes = {
  notes: '灵感便签',
  kanban: '项目看板',
  matrix: '优先级矩阵',
  wireframe: '界面线框图',
  story: '故事板',
  fish: '鱼骨图',
  plan: '项目排期',
  seats: '座位图',
}
export type TemplateId = DiagramKind | keyof typeof scenes
export const templateIds: TemplateId[] = [
  'flow',
  'mind',
  'swimlane',
  'kanban',
  'org',
  'architecture',
  'timeline',
  'notes',
  'matrix',
  'wireframe',
  'story',
  'state',
  'network',
  'er',
  'sequence',
  'fish',
  'plan',
  'seats',
]
export function templateName(key: TemplateId) {
  return isKind(key) ? diagramNames[key] : scenes[key]
}
export function makeTemplate(key: TemplateId, portrait = false): Fragment {
  if (isKind(key)) {
    const d = parseOutline(examples[key], key)
    if (key === 'architecture') {
      d.nodes.filter((n) => n.label.endsWith('库')).forEach((n) => (n.shape = 'data'))
    }
    if (key === 'flow' || key === 'swimlane') {
      d.nodes[0].shape = 'start'
      d.nodes.find((n) => n.label.endsWith('到账'))!.shape = 'end'
    }
    if (key === 'er') {
      d.nodes.forEach((n) => (n.label += '\n编号 · ID\n名称 · 文本\n创建时间 · 日期'))
    }
    return layout(d, !portrait && (key === 'swimlane' || key === 'flow'))
  }
  const { blocks, links }: Fragment = { blocks: [], links: [] }
  const notes = ['#ffecad', '#daf4e8', '#fbe3dc', '#e5e5ff']
  if (key === 'notes') {
    ;['问题是什么？', '用户的期望', '下一步验证', '值得尝试', '待确认', '新的灵感'].forEach((text, i) =>
      blocks.push(
        block('note', (i % 3) * 182, Math.floor(i / 3) * 165, 158, 140, text, {
          fill: notes[i % 4],
          rotation: i % 2 ? 2 : -2,
        }),
      ),
    )
  } else if (key === 'kanban' || key === 'matrix') {
    const quadrants = key === 'matrix'
    const items = quadrants
      ? [
          ['重要且紧急', '修复线上故障'],
          ['重要不紧急', '安排用户访谈'],
          ['紧急不重要', '回复会议邀请'],
          ['不紧急不重要', '整理收藏'],
        ]
      : [
          ['待开始', '整理需求', '设计原型'],
          ['进行中', '开发新功能'],
          ['已完成', '调研使用场景'],
        ]
    items.forEach(([name, ...list], i) => {
      const x = (quadrants ? i % 2 : i) * 244
      const y = (quadrants ? Math.floor(i / 2) : 0) * 196
      const frame = block('frame', x, y, 232, quadrants ? 184 : 340, name, {
        fill: ['#fff8ee', '#f2f4fd', '#edf9f7', '#faf3fa'][i],
        color: '#55747c',
      })
      blocks.push(frame)
      list.forEach((text, j) =>
        blocks.push(
          block('note', x + 16, y + 56 + j * 94, 200, 76, text, { fill: notes[i], container: frame.id }),
        ),
      )
    })
  } else if (key === 'wireframe' || key === 'story') {
    const phone = key === 'wireframe'
    const steps = phone
      ? ['订单详情', '申请退款', '已提交']
      : ['场景一 · 起因', '场景二 · 经过', '场景三 · 结果']
    let from = ''
    steps.forEach((title, i) => {
      const x = i * 310
      const f = block('frame', x, 0, 258, phone ? 440 : 255, title, { color: '#5c7c83', fill: '#ffffff' })
      blocks.push(
        f,
        block('rect', x + 20, 56, 218, phone ? 145 : 117, phone ? '商品图片' : '画面 ' + (i + 1), {
          fill: '#edf3f5',
          color: '#b4c9cc',
          container: f.id,
          dash: true,
        }),
        block('text', x + 20, phone ? 218 : 190, 218, 48, phone ? '商品名称\n¥ 128.00' : '补充场景说明', {
          size: 15,
          container: f.id,
        }),
      )
      if (phone) {
        blocks.push(
          block('pill', x + 24, 363, 210, 52, ['申请退款', '确认提交', '查看进度'][i], {
            color: '#087b70',
            fill: '#087b70',
            container: f.id,
          }),
        )
      }
      if (from) {
        links.push(link(from, f.id))
      }
      from = f.id
    })
  } else if (key === 'seats') {
    blocks.push(block('pill', 90, 0, 490, 62, '讲台', { fill: '#d8eee8' }))
    for (let i = 0; i < 24; i++) {
      blocks.push(
        block('rect', (i % 6) * 112, 100 + Math.floor(i / 6) * 85, 96, 66, String(i + 1).padStart(2, '0'), {
          fill: '#e6f0ff',
          color: '#6997b7',
        }),
      )
    }
  } else if (key === 'plan') {
    ;['调研', '设计', '开发', '验收', '上线'].forEach((title, i) => {
      blocks.push(
        block('text', 0, 65 * i + 48, 104, 44, title, { size: 16 }),
        block('rect', 130 + i * 94, 65 * i + 48, i === 2 ? 230 : 130, 42, '第 ' + (i + 1) + ' 周', {
          fill: notes[i % 4],
          color: '#62888a',
        }),
      )
    })
    blocks.push(block('text', 125, -12, 300, 45, '迭代排期', { bold: true, align: 'left' }))
  } else {
    const axis = block('arrow', 0, 195, 666, 1, '', { points: [0, 0, 666, 0] })
    blocks.push(axis, block('pill', 682, 165, 150, 60, '交付延期', { fill: '#d5f3ed', color: '#148b7c' }))
    ;['人员', '沟通', '流程', '工具', '资源', '环境'].forEach((title, i) => {
      const x = Math.floor(i / 2) * 208
      const y = i % 2 ? 338 : 0
      blocks.push(
        block('rect', x, y, 145, 52, title, { fill: notes[i % 4] }),
        block('line', x + 72, i % 2 ? 195 : 52, 85, 143, '', {
          points: i % 2 ? [0, 143, 85, 0] : [0, 0, 85, 143],
        }),
      )
    })
  }
  return { blocks: blocks.sort((a, b) => Number(b.kind === 'frame') - Number(a.kind === 'frame')), links }
}
export const diagramOptions = diagramKinds.map((value) => ({ value, label: diagramNames[value] }))
