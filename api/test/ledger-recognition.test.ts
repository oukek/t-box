import type { BillCategory } from '@t-box/shared'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { billOutputExample, instructions, parseRecognizedBill, parseRecognizedBills, recognizeBills } from '@t-box/ledger-server/finance/recognition'

import { DisclosureFilter } from '../src/ai-security/disclosure.js'

test('the real disclosure filter preserves the receipt schema across streamed chunks and still masks private instructions', () => {
  const filter = new DisclosureFilter([], [instructions])
  assert.notEqual(filter.mask(instructions), instructions)
  for (const count of [1, 2]) {
    const json = JSON.stringify({ ...billOutputExample, settlementCount: count, settlements: Array.from({ length: count }, (_, i) => ({ ...billOutputExample.settlements[0], settlementId: i + 1, type: i ? 'income' : 'expense' })) })
    let output = ''
    const stream = filter.stream((part) => {
      output += part
    })
    for (let i = 0; i < json.length; i += 7) {
      stream.push(json.slice(i, i + 7))
    }
    stream.finish()
    assert.equal(output, json)
    assert.equal(parseRecognizedBills(output, []).drafts.length, count)
  }
})
const categories: BillCategory[] = [{ id: 'fruit', label: '水果', type: 'expense', isDefault: true, icon: 'grocery', active: true, groupId: 'food', groupLabel: '吃喝餐饮' }]
const receipt = { isBill: true, multipleTransactions: false, currency: 'CNY', type: 'expense', amount: '28.5', date: '2026-12-01', categoryId: 'fruit', note: '水果店 苹果' }
test('receipt fields are normalized and parent is resolved from the allowed book category', () => {
  const draft = parseRecognizedBill(JSON.stringify({ ...receipt, groupId: 'forged' }), categories)
  assert.equal(draft.amount, '28.50')
  assert.equal(draft.groupId, 'food')
  assert.equal(draft.note, '水果店 苹果')
  assert.deepEqual(draft.warnings, [])
})
test('uncertain fields stay empty, including foreign/disabled/mismatched categories and invalid dates', () => {
  for (const categoryId of ['foreign-book', 'food', null]) {
    const draft = parseRecognizedBill(JSON.stringify({ ...receipt, categoryId, amount: null, date: '2026-02-30' }), categories)
    assert.equal(draft.amount, null)
    assert.equal(draft.date, null)
    assert.equal(draft.categoryId, null)
    assert.equal(draft.warnings.length, 3)
  }
  assert.equal(parseRecognizedBill(JSON.stringify({ ...receipt, type: 'income' }), categories).categoryId, null)
  assert.equal(parseRecognizedBill(JSON.stringify(receipt), [{ ...categories[0]!, active: false }]).categoryId, null)
  assert.equal(parseRecognizedBill(JSON.stringify({ ...receipt, currency: 'USD' }), categories).amount, null)
  assert.equal(parseRecognizedBill(JSON.stringify({ ...receipt, note: 'a'.repeat(300) }), categories).note.length, 200)
})
test('ambiguous legacy multiple transactions, non-bills and malformed model output cannot become a bill draft', () => {
  for (const value of ['not json', 'null', '[]', JSON.stringify({ ...receipt, isBill: false }), JSON.stringify({ ...receipt, multipleTransactions: true })]) {
    assert.throws(() => parseRecognizedBill(value, categories))
  }
})

const settled = { kind: 'settlement', settlementId: 1, type: 'expense', currency: 'CNY', amount: '18', date: '2026-12-03', categoryId: 'fruit', note: '水果店' }
function batch(settlementCount: number, settlements: unknown[]) {
  return JSON.stringify({ isBill: true, settlementCount, settlements })
}

test('one checkout with several individual prices uses only the amount actually paid', () => {
  const output = batch(1, [
    { kind: 'item', amount: '8', note: '苹果' },
    { kind: 'item', amount: '12', note: '橙子' },
    { kind: 'summary', amount: '20', note: '优惠前' },
    settled,
    { ...settled, note: '重复的实付行' },
    { kind: 'pending', amount: '10' },
    { kind: 'cancelled', amount: '15' },
  ])
  const { drafts } = parseRecognizedBills(output, categories)
  assert.deepEqual(drafts.map((draft) => draft.amount), ['18.00'])
  assert.deepEqual(parseRecognizedBill(output, categories), drafts[0])
})

test('separate orders with equal amounts survive and mixed income uses its own active category', () => {
  const income: BillCategory = { ...categories[0]!, id: 'pay', label: '稿费', groupId: 'salary', groupLabel: '工资薪金', type: 'income' }
  const output = batch(3, [
    settled,
    { ...settled, settlementId: 2 },
    { ...settled, settlementId: 3, type: 'income', amount: '500', categoryId: 'pay', groupId: 'forged', note: '稿费' },
    { kind: 'summary', amount: '464', note: '净收入' },
  ])
  const { drafts } = parseRecognizedBills(output, [...categories, income])
  assert.deepEqual(drafts.map((draft) => [draft.amount, draft.type, draft.groupId]), [
    ['18.00', 'expense', 'food'],
    ['18.00', 'expense', 'food'],
    ['500.00', 'income', 'salary'],
  ])
  assert.throws(() => parseRecognizedBill(output, categories), /多笔结算/)
})

test('undated text uses the reference day without guessing missing receipt dates or malformed dates', () => {
  const output = batch(3, [
    { ...settled, date: null },
    { ...settled, settlementId: 2, date: '2026-02-30' },
    { ...settled, settlementId: 3, currency: 'USD', type: 'income' },
  ])
  assert.equal(parseRecognizedBills(output, categories).drafts[0]!.date, null)
  const { drafts } = parseRecognizedBills(output, categories, '2026-12-12')
  assert.deepEqual(drafts.map((draft) => draft.date), ['2026-12-12', null, '2026-12-03'])
  assert.equal(drafts[2]!.categoryId, null)
  assert.equal(drafts[2]!.amount, null)
})

test('unverified settlement counts, conflicting duplicates, and overflow never produce a partial batch', () => {
  for (const output of [
    batch(0, []),
    batch(1, [{ kind: 'item', amount: '7' }]),
    batch(1, [{ ...settled, kind: 'uncertain' }]),
    batch(1, [{ ...settled, status: 'pending' }]),
    batch(1, [{ ...settled, settled: false }]),
    batch(1, [{ kind: 'settlement', settlementId: 1 }]),
    batch(2, [settled, { ...settled, settlementId: 3 }]),
    batch(2, [settled, settled]),
    batch(2, [settled, null]),
    batch(1, [settled, { ...settled, amount: '20' }]),
    batch(21, []),
  ]) {
    assert.throws(() => parseRecognizedBills(output, categories))
  }
  const twenty = Array.from({ length: 20 }, (_, index) => ({ ...settled, settlementId: index + 1 }))
  assert.equal(parseRecognizedBills(batch(20, twenty), categories).drafts.length, 20)
})

test('a combined purchase and a sale remain separate and transport errors stay in the audit log', async () => {
  const description = '昨天买了水果 12 元草莓和 5 元香蕉，记一笔就行了，还有卖出了 40 元草莓和香蕉做成的甜品'
  const logs: unknown[] = []
  const repo = { findOne: async () => null, insert: async () => {}, update: async () => {} }
  const source = { getRepository: () => repo }
  let fail = false
  const services = {
    finance: { operations: { validateKey() {} }, categories: async () => categories },
    identity: { limit() {} },
    access: { source, check: async () => ({ book: { template: 'daily' } }), transaction: async (_a: unknown, _b: unknown, _c: unknown, work: (db: typeof source) => unknown) => work(source) },
    recognition: {
      check: async () => {},
      recordAnalysis: async (_a: unknown, _id: string, data: unknown) => {
        logs.push(data)
      },
      text: async (_a: unknown, input: { instructions: string, content: { text: string }[] }) => {
        assert.equal(JSON.parse(input.content[0]!.text).description, description)
        assert.match(input.instructions, /合并只适用于该次购买/)
        if (fail) {
          throw Object.assign(new Error('模型响应标识不一致'), { code: 'PROVIDER_FAILED' })
        }
        return batch(2, [{ ...settled, amount: '17' }, { ...settled, settlementId: 2, type: 'income', amount: '40', note: '甜品' }])
      },
    },
  }
  const run = () => recognizeBills(services as unknown as Parameters<typeof recognizeBills>[0], { user: { id: 'test' } } as Parameters<typeof recognizeBills>[1], 'book', 'key', { text: description }, new AbortController().signal)
  assert.deepEqual((await run()).drafts.map(({ type, amount }) => [type, amount]), [['expense', '17.00'], ['income', '40.00']])
  fail = true
  await assert.rejects(run(), { code: 'RECOGNITION_FAILED', message: '识别未完成，请稍后重试或手动记账' })
  assert.deepEqual(logs[1], { status: 'failed', source: 'text', reason: '模型响应标识不一致' })
})
