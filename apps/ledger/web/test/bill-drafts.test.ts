import type { BillCategory, RecognizedBillDraft } from '@t-box/ledger-contracts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isAmountExpression } from '../src/bills/amountExpression'
import { manualDraft, prepareBills, recognizedDrafts, summarizeDrafts } from '../src/bills/billDrafts'
import { formatBillCategory } from '../src/bills/format'
import { recognitionAttemptEnded } from '../src/bills/ledgerApi'
import { recognitionMessage } from '../src/bills/recognitionMessage'

const categories: BillCategory[] = [
  { id: 'food', type: 'expense', label: '餐饮', icon: 'other', isDefault: true },
  { id: 'pay', type: 'income', label: '工资', icon: 'other', isDefault: true },
]
const example: RecognizedBillDraft = {
  amount: '18.50',
  categoryId: 'food',
  categoryLabel: '餐饮',
  groupId: null,
  groupLabel: null,
  date: '2026-12-15',
  type: 'expense',
  note: '午餐',
  warnings: [],
}
test('manual input allows incomplete arithmetic, never turns pasted descriptions into a number', () => {
  for (const value of ['', '18.', '（1＋2）×３÷２−', '1/3*3']) {
    assert.equal(isAmountExpression(value), true)
  }
  for (const value of ['一杯咖啡', '20元 30元', '12e2', '￥18', '早餐十二元，收到稿费五百元']) {
    assert.equal(isAmountExpression(value), false)
  }
})
test('each settlement keeps its own fields, selections and attachment references', () => {
  const draft = manualDraft()
  draft.note = '自填备注'
  const rows = recognizedDrafts([example, { ...example, amount: '500.00', type: 'income', categoryId: 'pay', note: '稿费' }], draft, 'photo')
  assert.deepEqual(rows.map((row) => row.note), ['自填备注', '稿费'])
  rows[0]!.attachmentResourceIds!.pop()
  rows[1]!.amount = '300+199.99'
  assert.deepEqual(summarizeDrafts(rows), { count: 2, incomplete: false, income: '499.99', expense: '18.50' })
  const { inputs } = prepareBills(rows, categories, false)
  assert.equal(inputs?.length, 2)
  assert.deepEqual(inputs?.[0]?.attachmentResourceIds, [])
  assert.deepEqual(inputs?.[1], { type: 'income', category: 'pay', amount: '499.99', date: example.date, note: '稿费', attachmentResourceIds: ['photo'], accountId: null })
  rows[0]!.included = false
  assert.equal(prepareBills(rows, categories, false).inputs?.[0]?.type, 'income')
  assert.equal(summarizeDrafts(rows).expense, '0.00')
  rows[1]!.included = false
  assert.ok(prepareBills(rows, categories, false).error)
})
test('recognition retries keep the request key until a definitive rejection', () => {
  for (const error of [new Error('offline'), { status: 408 }, { status: 504 }, { status: 409, code: 'RECOGNITION_PENDING' }]) {
    assert.equal(recognitionAttemptEnded(error), false)
  }
  for (const error of [{ status: 422 }, { status: 409, code: 'RECOGNITION_FAILED' }]) {
    assert.equal(recognitionAttemptEnded(error), true)
  }
})
test('invalid included records block the entire batch and identify the row for review', () => {
  for (const patch of [{ type: null }, { categoryId: 'pay' }, { date: null }, { amount: null }, { amount: '0/0' }] as const) {
    const rows = recognizedDrafts([example, { ...example, ...patch }], manualDraft())
    const result = prepareBills(rows, categories, false)
    assert.equal(result.index, 1)
    assert.equal(result.inputs, undefined)
    rows[1]!.included = false
    assert.equal(prepareBills(rows, categories, false).inputs?.length, 1)
  }
})

test('recognition feedback does not expose raw SDK errors or show iOS billing prompts', () => {
  for (const code of ['PROVIDER_FAILED', 'RECOGNITION_INVALID', 'QUOTA_INSUFFICIENT', 'RECOGNITION_PENDING', undefined]) {
    const error = Object.assign(new Error('模型响应标识不一致'), { code })
    assert.doesNotMatch(recognitionMessage(error, false), /模型响应/)
    assert.doesNotMatch(recognitionMessage(error, true), /模型响应|AI|充值|额度/)
  }
})

test('category paths include the current parent without inventing or repeating a group', () => {
  assert.equal(formatBillCategory({ label: '水果', groupLabel: '吃喝餐饮' }), '吃喝餐饮 / 水果')
  assert.equal(formatBillCategory({ label: '经营收入', groupLabel: '副业经营' }), '副业经营 / 经营收入')
  assert.equal(formatBillCategory({ label: '其他收入', groupLabel: '其他收入' }), '其他收入')
  assert.equal(formatBillCategory({ label: '自定义' }), '自定义')
  assert.equal(formatBillCategory(), '未知分类')
})
