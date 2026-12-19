import type { SearchPanel, SearchPanelRenderer } from '@t-box/app-sdk'
import { conversionCatalog, convertUnits } from '@t-box/converter-core'

function help(text: string): SearchPanel {
  return {
    view: { kind: 'column', children: [
      { kind: 'text', text, style: 'caption' },
      { kind: 'row', children: [
        { kind: 'button', text: '3 千米 → 米', action: 'distance' },
        { kind: 'button', text: '1 小时 → 分钟', action: 'time' },
      ] },
    ] },
    actions: [
      { id: 'distance', title: '距离示例', type: 'fill', value: '3 千米 转 米' },
      { id: 'time', title: '时间示例', type: 'fill', value: '1 小时 转 分钟' },
    ],
  }
}

/** A live, isolated SDK provider. Only this app understands unit names and conversion rules. */
export const converterPanel: SearchPanelRenderer = ({ query }) => {
  if (query.length > 260) {
    return help('换算内容过长，请精简数值和单位')
  }
  const value = /^[+\-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+\-]?\d+)?/i.exec(query)?.[0]
  const parts = value && query.slice(value.length).split(/转|→|->|\sto\s/i).map((part) => part.trim())
  if (!value || !parts || parts.length !== 2 || !parts[0] || !parts[1]) {
    return help('输入数值和单位，例如 3 km to m')
  }
  const [from, to] = parts
  const candidates = conversionCatalog.filter((entry) => [from, to].every((label) =>
    entry.units.some((unit) => [unit.id, unit.symbol, unit.name, ...unit.aliases].includes(label))))
  const category = candidates.find((entry) => entry.id === 'temperature') ?? (candidates.length === 1 ? candidates[0] : undefined)
  if (!category) {
    return help('请使用同一类别中含义明确的单位，并检查大小写')
  }
  try {
    const converted = convertUnits({ category: category.id, value, from, to: [to] })
    const result = converted.results[0]!
    const target = result.value + ' ' + result.unit.symbol
    const source = converted.value + ' ' + converted.from.symbol
    return {
      view: { kind: 'column', children: [
        { kind: 'split', children: [
          { kind: 'card', children: [{ kind: 'text', text: converted.from.name, style: 'caption' }, { kind: 'text', text: source, style: 'title' }] },
          { kind: 'card', children: [{ kind: 'text', text: result.unit.name, style: 'caption' }, { kind: 'text', text: target, style: 'title' }] },
        ] },
        { kind: 'row', children: [
          { kind: 'button', text: '复制结果', action: 'copy' },
          { kind: 'button', text: '反向换算', action: 'reverse' },
          { kind: 'button', text: '打开换算', action: 'open' },
        ] },
      ] },
      primary: 'copy',
      actions: [
        { id: 'copy', type: 'copy', title: '复制结果', value: target },
        { id: 'reverse', type: 'fill', title: '反向换算', value: target + ' 转 ' + converted.from.symbol },
        { id: 'open', type: 'open', title: '打开换算', params: { category: category.id, from: converted.from.id, to: result.unit.id, value: converted.value } },
      ],
    }
  } catch {
    return help('暂时无法换算，请检查数值和单位')
  }
}
