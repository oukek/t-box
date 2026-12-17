import type { LedgerStatistics } from '@t-box/ledger-contracts'
import { fromCents, toCents } from '../bills/format.js'

type Category = LedgerStatistics['categories'][number]
export function categoryDistribution(rows: readonly Category[], type: 'expense' | 'income', level: 'group' | 'category') {
  const result = new Map<string, { category: string, label: string, amount: string, count: number }>()
  for (const row of rows) {
    if (row.type !== type) {
      continue
    }
    const key = level === 'group' ? row.groupId || `${row.type}-other` : row.category
    const label = level === 'group' ? row.groupLabel || '未分组' : row.label || '历史分类'
    const before = result.get(key)
    result.set(key, { category: key, label, amount: fromCents(toCents(before?.amount || '0.00') + toCents(row.amount)), count: (before?.count || 0) + row.count })
  }
  return [...result.values()].sort((a, b) => toCents(a.amount) > toCents(b.amount) ? -1 : toCents(a.amount) < toCents(b.amount) ? 1 : 0)
}

export function categoryTrend(stats: LedgerStatistics | undefined, type: 'expense' | 'income', level: 'group' | 'category', selected: string) {
  const metadata = new Map((stats?.categories || []).map((row) => [row.category, row]))
  const amounts = new Map<string, bigint>()
  for (const row of stats?.categorySeries || []) {
    if (row.type !== type) {
      continue
    }
    const key = level === 'group' ? metadata.get(row.category)?.groupId || `${row.type}-other` : row.category
    if (key === selected) {
      amounts.set(row.date, (amounts.get(row.date) || 0n) + toCents(row.amount))
    }
  }
  return (stats?.series || []).map((row) => ({ ...row, income: type === 'income' ? fromCents(amounts.get(row.date) || 0n) : '0.00', expense: type === 'expense' ? fromCents(amounts.get(row.date) || 0n) : '0.00' }))
}
