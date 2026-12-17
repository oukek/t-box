import type { LedgerStatistics } from '@t-box/shared'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { categoryDistribution, categoryTrend } from '@t-box/ledger-web/books/categoryStatistics'

const categories: LedgerStatistics['categories'] = [
  { category: 'fruit', type: 'expense', amount: '0.10', count: 2, label: '水果', groupId: 'food', groupLabel: '吃喝' },
  { category: 'meal', type: 'expense', amount: '-0.20', count: 0, label: '餐饮', groupId: 'food', groupLabel: '吃喝' },
  { category: 'salary', type: 'income', amount: '100.00', count: 1, label: '工资', groupId: 'work', groupLabel: '工作' },
]
test('group totals preserve exact signed refunds, child IDs and income separation', () => {
  assert.deepEqual(categoryDistribution(categories, 'expense', 'group'), [{ category: 'food', label: '吃喝', amount: '-0.10', count: 2 }])
  assert.equal(categoryDistribution(categories, 'expense', 'category').length, 2)
  assert.equal(categoryDistribution(categories, 'income', 'group')[0]!.amount, '100.00')
})
test('selected group and leaf trends preserve empty dates and refunds without leaking other groups', () => {
  const day = (date: string) => ({ date, income: '100.00', expense: '999.00', cashIn: '100.00', cashOut: '999.00', receivableChange: '0.00', payableChange: '0.00', count: 0 })
  const stats = { categories, series: [day('2026-12-01'), day('2026-12-02')], categorySeries: [
    { date: '2026-12-01', category: 'fruit', type: 'expense', amount: '0.10' },
    { date: '2026-12-01', category: 'meal', type: 'expense', amount: '-0.20' },
    { date: '2026-12-01', category: 'salary', type: 'income', amount: '100.00' },
  ] } as LedgerStatistics
  assert.deepEqual(categoryTrend(stats, 'expense', 'group', 'food').map((row) => [row.income, row.expense]), [['0.00', '-0.10'], ['0.00', '0.00']])
  assert.equal(categoryTrend(stats, 'expense', 'category', 'fruit')[0]!.expense, '0.10')
  assert.equal(categoryTrend(stats, 'income', 'category', 'salary')[0]!.income, '100.00')
  assert.deepEqual(categoryTrend(undefined, 'expense', 'group', 'food'), [])
})
