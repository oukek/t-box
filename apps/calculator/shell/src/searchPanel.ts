import type { SearchPanel, SearchPanelAction, SearchPanelNode } from '@t-box/app-contracts'
import type { ShellSearchPanel } from '@t-box/app-shell-sdk'
import type { CalculationInput, CalculationResult } from '@t-box/calculator-contracts'
import { calculate, calculationHistory, historyKey, historyLimit, historyRecord, latestAnswer } from '@t-box/calculator-contracts'
import { keypad, keypadInput } from './keypad'

// Shared by JS and NSRegularExpression. Each branch consumes a disjoint token.
// Plain numbers, phone numbers, dates, URLs, file names and ordinary names stay searchable.
const functions = 'sin|cos|tan|asin|acos|atan|sinh|cosh|tanh|ln|log2?|sqrt|cbrt|exp|abs|floor|ceil|round|sign|fact|min|max|hypot|pow|gcd|lcm|ncr|npr'
const formula = String.raw`^(?![0-9]{4}[-/][0-9]{1,2}[-/][0-9]{1,2}$)(?![+]?[0-9][0-9 ]{6,}$)(?=[0-9.π（(+−-]|(?:pi|ans|e)\b|(?:${functions})\s*[(（])(?=.*(?:[()（）+−*/×÷^!%π]|[0-9)]\s*-|mod|ans|pi))(?:(?:${functions})\s*(?=[(（])|[0-9.()（）+−*/×÷^!%π,，\s-]|pi|ans|mod|e)+$`

function label(expression: string) {
  return expression.length > 110 ? expression.slice(0, 72) + '…' + expression.slice(-32) : expression
}

function button(action: string, text: string): SearchPanelNode {
  return { kind: 'button', action, text }
}

export const calculatorPanel: ShellSearchPanel = {
  previewOnSelect: true,
  menu: { island: { label: '快捷计算', symbol: 'widget', accepts: ['formula'] } },
  prefix: '=',
  pattern: formula,
  async render({ query: text, action, storage, memory, surface }) {
    // Menus have no expression field. History and Continue must feed the same
    // keypad as buttons, including when the host refreshes without a query.
    const input = surface === 'menu' ? '' : surface === 'island' ? text.trim().replace(/^=/, '') : text
    if (surface === 'menu' && text && !action) {
      memory.set('keypad', text)
    }
    const records = calculationHistory(await storage?.get(historyKey).catch(() => []))
    const formulas = records.filter(({ input }) => ['basic', 'scientific'].includes(input.kind) && input.values.expression)
    if (action === 'clear') {
      return {
        panel: {
          view: {
            kind: 'card',
            children: [
              { kind: 'text', style: 'title', text: '清空本机计算历史？' },
              { kind: 'text', text: '这个账号在计算器和搜索中的所有计算记录都会清空，操作无法撤销。' },
              { kind: 'row', children: [button('cancel', '取消'), button('confirmClear', '确认清空')] },
            ],
          },
          actions: [{ id: 'cancel', type: 'callback', title: '取消' }, { id: 'confirmClear', type: 'callback', title: '确认清空' }],
          primary: 'cancel',
        },
      }
    }
    if (action === 'confirmClear') {
      await storage?.set(historyKey, [])
      memory.clear()
      records.length = formulas.length = 0
    }
    if (input) {
      memory.delete('keypad')
    }
    const query = input || keypadInput(memory, action)
    const angle = memory.get('angle') === 'rad' ? 'rad' : 'deg'
    const ans = memory.get('ans') ?? latestAnswer(records)
    const request: CalculationInput = { kind: 'scientific', values: { expression: query, angle, ans } }
    let result: CalculationResult | undefined
    if (query) {
      try {
        result = calculate(request)
      } catch { /* Incomplete text stays editable and never becomes a history record. */ }
    }
    const value = result?.items[0]?.value
    const answer = value?.startsWith('-') ? '(' + value + ')' : value
    async function confirm() {
      if (!result || !value || !answer || query === memory.get('confirmed')) {
        return
      }
      // A fill can return before the device-store lock is released. Make ANS
      // usable immediately and allow a failed write to be explicitly retried.
      memory.set('confirmed', answer)
      memory.set('ans', value)
      const record = historyRecord(request, result)
      try {
        await storage?.prepend(historyKey, record, historyLimit)
      } catch (error) {
        if (memory.get('confirmed') === answer) {
          memory.delete('confirmed')
        }
        throw error
      }
      if (storage) {
        formulas.unshift(record)
      }
    }
    if (action === 'key-equals' && answer) {
      await confirm()
      memory.set('keypad', answer)
    }
    const children: SearchPanelNode[] = []
    const actions: SearchPanelAction[] = []
    const panel: SearchPanel = { view: { kind: 'column', children }, actions }
    if (value) {
      children.push({ kind: 'result', text: angle === 'rad' ? label(query) + ' · RAD' : label(query), value, action: 'copy' })
      panel.primary = 'copy'
      panel.alternate = 'continue'
      actions.push({ id: 'copy', type: 'copy', title: '复制结果', value }, { id: 'continue', type: 'fill', title: '继续计算', value: answer! })
    } else if (!input) {
      children.push({ kind: 'result', text: action === 'key-equals' && query ? '请检查算式' : '快捷计算', value: label(query) || '0' })
    } else {
      children.push({ kind: 'text', style: 'caption', text: '请检查数字、运算符或括号' })
    }
    if (!input && action !== 'more') {
      children.push(keypad(actions))
    }
    const controls: SearchPanelNode[] = []
    if (value) {
      controls.push(button('continue', '继续计算'))
    }
    const params: Record<string, string> = { kind: 'scientific' }
    if (query) {
      params.expression = query
      if (angle !== 'deg') {
        params.angle = angle
      }
      if (/ans/i.test(query)) {
        params.ans = ans
      }
    }
    actions.push({ id: 'open', type: 'open', title: '打开计算器', quick: true, params })
    controls.push(button('open', '打开计算器'))
    if (formulas.length) {
      const expanded = action === 'more'
      const recent = formulas.slice(0, expanded ? historyLimit : 3)
      children.push({ kind: 'text', text: '最近计算', style: 'caption' }, {
        kind: 'list',
        children: recent.map(({ input, result }, index) => {
          const id = 'restore-' + index
          const expression = input.values.expression!
          actions.push({ id, type: 'fill', title: '重新编辑', value: expression })
          return { kind: 'item', text: label(expression), value: result.items[0]!.value, action: id }
        }),
      })
      if (formulas.length > 3) {
        const id = expanded ? 'less' : 'more'
        const title = expanded ? '收起' : '更多历史'
        actions.push({ id, type: 'callback', title })
        controls.push(button(id, title))
      }
      actions.push({ id: 'clear', type: 'callback', title: '清空历史' })
      controls.push(button('clear', '清空历史'))
    }
    children.push({ kind: 'row', children: controls })
    return {
      panel,
      async accepted(id) {
        if (id.startsWith('restore-')) {
          const previous = formulas[Number(id.slice(8))]?.input.values
          memory.set('angle', previous?.angle ?? 'deg')
          memory.set('ans', previous?.ans ?? '0')
          memory.delete('confirmed')
        } else if (result && value && (id === 'copy' || id === 'continue')) {
          // A copy immediately after pressing = is still the same calculation.
          if (action !== 'key-equals') {
            await confirm()
          }
        }
      },
    }
  },
}
