import type { Diagram, DiagramKind } from '@t-box/whiteboard-contracts'
import { BoardError, parseDiagram, validateDiagram } from '@t-box/whiteboard-contracts'

/** Pure offline shorthand. Lane tags in square brackets and edge conditions in pipes. */
export function parseOutline(input: string, type: DiagramKind = 'flow'): Diagram {
  const raw = input.trim()
  if (!raw || raw.length > 32000) {
    throw BoardError.BOARD_FORMAT('请填写要绘制的内容')
  }
  if (raw.startsWith('{') || raw.startsWith('\x60\x60\x60')) {
    return parseDiagram(raw)
  }
  const lines = raw.split(/\r?\n/).filter((s) => s.trim())
  const d: Diagram = { version: 1, type, title: '', nodes: [], edges: [] }
  const keys = new Map<string, string>()
  const tree = type === 'mind' || type === 'org'
  function add(text: string, unique = false) {
    const trimmed = text.trim().replace(/^[-*•]\s+/, '')
    if (!trimmed) {
      throw BoardError.BOARD_FORMAT('箭头两侧都需要填写节点名称')
    }
    const lane =
      type === 'swimlane'
        ? trimmed.match(/^(?:\[([^\]]+)\]|【([^】]+)】|([^：:\s]{1,24})[：:])(.+)$/)
        : null
    if (type === 'swimlane' && !lane) {
      throw BoardError.BOARD_FORMAT('泳道中的每一步请写成「角色：动作」')
    }
    const label = (lane?.[4] ?? trimmed).trim()
    const role = (lane?.[1] || lane?.[2] || lane?.[3])?.trim()
    const key = JSON.stringify([role, label])
    if (!unique && keys.has(key)) {
      return keys.get(key)!
    }
    const id = 'n' + (d.nodes.length + 1)
    d.nodes.push({
      id,
      label,
      ...(role && { lane: role }),
      ...(/[?？]$/.test(label) && { shape: 'decision' as const }),
    })
    keys.set(key, id)
    if (!d.title) {
      d.title = label.slice(0, 60)
    }
    return id
  }
  if (type === 'sequence') {
    for (const line of lines) {
      const arrow = /->|→|=>/.exec(line)
      const rest = arrow ? line.slice(arrow.index + arrow[0].length) : ''
      const colon = rest.search(/[:：]/)
      if (!arrow || colon < 1 || !rest.slice(colon + 1).trim()) {
        throw BoardError.BOARD_FORMAT('请按「发起者 → 接收者：消息」逐行填写')
      }
      d.edges.push({ from: add(line.slice(0, arrow.index)), to: add(rest.slice(0, colon)), label: rest.slice(colon + 1).trim() })
    }
  } else if (tree && !/->|=>|→/.test(raw)) {
    const stack: { indent: number, id: string }[] = []
    for (const line of lines) {
      const indent = (line.match(/^\s*/)?.[0] ?? '').replace(/\t/g, '  ').length
      while (stack.length && stack.at(-1)!.indent >= indent) {
        stack.pop()
      }
      if (!stack.length && d.nodes.length) {
        throw BoardError.BOARD_FORMAT('导图只保留一个根主题，请为下级项目添加缩进')
      }
      const id = add(line, true)
      if (stack.length) {
        d.edges.push({ from: stack.at(-1)!.id, to: id })
      }
      stack.push({ indent, id })
    }
  } else {
    let last = ''
    const paths = /->|=>|→/.test(raw)
    for (const line of lines) {
      let from = paths ? '' : last
      for (const part of line.split(/->|=>|→/).map((part) => part.trim())) {
        const conditional = part.match(/^\|([^|]+)\|(.+)$/)
        const to = add(conditional?.[2] ?? part)
        if (from && !d.edges.some((e) => e.from === from && e.to === to && e.label === conditional?.[1])) {
          d.edges.push({ from, to, ...(conditional && { label: conditional[1] }) })
        }
        from = to
      }
      last = from
    }
  }
  return validateDiagram(d)
}

export const examples: Record<DiagramKind, string> = {
  flow: '提交申请 → 审核通过？ → |是| 退款到账\n审核通过？ → |否| 补充资料 → 提交申请',
  mind: '新产品发布\n  准备\n    用户访谈\n    功能验证\n  上线\n    发布公告\n    反馈跟进',
  org: '产品团队\n  设计组\n    视觉设计\n    交互设计\n  工程组\n    客户端\n    服务端',
  swimlane:
    '客户：申请退款 → 客服：审核通过？ → |是| 财务：原路退款 → 客户：确认到账\n客服：审核通过？ → |否| 客户：补交凭证 → 客服：审核通过？',
  state: '待支付 → 已付款 → 已发货 → 已完成\n待支付 → 已取消',
  architecture: '网页端 → 接口网关 → 订单服务 → 订单库\n移动端 → 接口网关 → 支付服务 → 消息队列',
  network: '项目 → 客户 → 反馈 → 项目\n项目 → 团队 → 产品 → 客户',
  timeline: '调研 → 设计 → 开发 → 测试 → 发布',
  sequence:
    '用户 → 客户端：提交订单\n客户端 → 订单服务：校验库存\n订单服务 → 客户端：返回订单号\n客户端 → 用户：确认成功',
  er: '客户 → |1 对多| 订单 → |1 对多| 订单明细\n订单明细 → |多对 1| 商品',
}
