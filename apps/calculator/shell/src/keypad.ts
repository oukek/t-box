import type { SearchPanelAction, SearchPanelNode } from '@t-box/app-contracts'

const keys = [
  ['clear', 'AC'],
  ['delete', '⌫'],
  ['percent', '%'],
  ['divide', '÷'],
  ['7', '7'],
  ['8', '8'],
  ['9', '9'],
  ['multiply', '×'],
  ['4', '4'],
  ['5', '5'],
  ['6', '6'],
  ['minus', '−'],
  ['1', '1'],
  ['2', '2'],
  ['3', '3'],
  ['plus', '+'],
  ['0', '0'],
  ['point', '.'],
  ['answer', 'ANS'],
  ['equals', '='],
] as const

export function keypad(actions: SearchPanelAction[]): SearchPanelNode {
  return {
    kind: 'grid',
    columns: 4,
    children: keys.map(([key, text]) => {
      const id = 'key-' + key
      actions.push({ id, type: 'callback', title: text })
      const style = key === 'equals' ? 'primary' : /[÷×−+]/.test(text) ? 'accent' : 'key'
      return { kind: 'button', text, action: id, style }
    }),
  }
}

function edit(value: string, key: string, confirmed: boolean) {
  if (key === 'AC') {
    return ''
  }
  if (key === '⌫') {
    if (confirmed && value.startsWith('(-') && value.endsWith(')')) {
      const remaining = value.slice(1, -2)
      return remaining === '-' ? '' : remaining
    }
    return value.endsWith('ANS') ? value.slice(0, -3) : value.slice(0, -1)
  }
  if (/[÷×−+]/.test(key)) {
    const base = value.replace(/[÷×−+]$/, '')
    return (base || (key === '−' ? '' : '0')) + key
  }
  if (key === '%') {
    return /[\dS)]$/.test(value) ? value + key : value
  }
  const base = confirmed ? '' : value
  const token = base.split(/[÷×−+]/).at(-1) ?? ''
  if (key === '.') {
    if (!token) {
      return base + '0.'
    }
    return /[.%S]$/.test(token) || token.includes('.') ? base : base + '.'
  }
  if (token && (key === 'ANS' || /[%S]$/.test(token))) {
    return base + '×' + key
  }
  return (token === '0' ? base.slice(0, -1) : base) + key
}

/** Keep unconfirmed clicks in the current preview only, separate from typed formulas and history. */
export function keypadInput(memory: Map<string, string>, action?: string) {
  const expression = memory.get('keypad') ?? ''
  const key = keys.find(([id]) => action === 'key-' + id)?.[1]
  if (!key || key === '=') {
    return expression
  }
  const next = edit(expression, key, memory.get('confirmed') === expression)
  if (next.length > 2000) {
    return expression
  }
  memory.delete('confirmed')
  memory.set('keypad', next)
  return next
}
