import assert from 'node:assert/strict'
import { test } from 'node:test'
import { quickBill } from '../src/bills/quickBill'

test('quick bill only suggests a single explicit positive amount', () => {
  for (const input of ['午餐 36', '午餐￥ 36元', '支出 午餐 36 块钱', '36 午餐', '36元 午餐']) {
    assert.deepEqual(quickBill(input), { amount: '36', note: '午餐', type: 'expense' })
  }
  assert.deepEqual(quickBill('收入 工资 ¥ 200.50'), { amount: '200.50', note: '工资', type: 'income' })
  assert.deepEqual(quickBill('12.5 工资'), { amount: '12.5', note: '工资', type: 'income' })
  assert.equal(quickBill('0.01').amount, '0.01')
})

test('multiple amounts, calculations, dates and malformed amounts stay as notes for review', () => {
  for (const note of ['昨天买水果 12 元，收到 40 元', '12 + 5', '午餐 -12', '0元', '1.234元', '12:30 开会', '2026-04-05', '12个苹果', '10.2.3', '¥12*', '早餐 十二元']) {
    assert.deepEqual(quickBill(note), { amount: '', note })
  }
})
