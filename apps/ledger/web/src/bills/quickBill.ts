import { normalizeAmount } from './format'

/** Conservative manual fallback for a single amount. Never sum unrelated numbers. */
export function quickBill(text: string): { note: string, amount: string, type?: 'income' | 'expense' } {
  const input = text.trim()
  const fallback = { note: input.slice(0, 200), amount: '' }
  const numbers = [...input.matchAll(/[\d.]+/g)]
  const number = numbers[0]
  if (!number || numbers.length !== 1 || !normalizeAmount(number[0])) {
    return fallback
  }
  const prefix = input.slice(0, number.index).trim().replace(/[¥￥]$/, '').trim()
  const rest = input.slice(number.index + number[0].length)
  const suffix = rest.trimStart().replace(/^(?:元|块钱|块)/, '').trim()
  const separated = /^(?:元|块钱|块)?\s/.test(rest)
  if (/[-+*/:：−×÷]$/.test(prefix) || (suffix && (prefix || !separated))) {
    return fallback
  }
  const label = prefix || suffix
  const note = label.replace(/^(?:收入|支出)\s*/, '').trim()
  return { note: note.slice(0, 200), amount: number[0], type: /^(?:收入|收到|工资|进账)/.test(label) ? 'income' : 'expense' }
}
