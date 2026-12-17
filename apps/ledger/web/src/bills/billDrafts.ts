import type { BillCategory, BillInput, RecognizedBillDraft } from '@t-box/ledger-contracts'
import { calculateAmount } from './amountExpression'
import { fromCents, localDate, toCents } from './format'

export interface BillDraft extends Omit<BillInput, 'type'> {
  type: BillInput['type'] | null
  included: boolean
  warnings: string[]
}

export function manualDraft(bill?: BillInput): BillDraft {
  return {
    type: bill?.type ?? 'expense',
    amount: bill?.amount ?? '',
    category: bill?.category ?? '',
    date: bill?.date ?? localDate(),
    note: bill?.note ?? '',
    accountId: bill?.accountId ?? null,
    attachmentResourceIds: [],
    included: true,
    warnings: [],
  }
}

export function recognizedDrafts(results: RecognizedBillDraft[], previous: BillDraft, resourceId?: string): BillDraft[] {
  return results.map((result, index) => ({
    type: result.type,
    amount: result.amount ?? '',
    date: result.date ?? '',
    category: result.categoryId ?? '',
    note: (index === 0 && previous.note.trim()) || result.note,
    accountId: previous.accountId ?? null,
    attachmentResourceIds: resourceId ? [resourceId] : [...(previous.attachmentResourceIds ?? [])],
    included: true,
    warnings: result.warnings,
  }))
}

export function summarizeDrafts(rows: BillDraft[]) {
  const sums = { expense: 0n, income: 0n }
  let count = 0
  let incomplete = false
  for (const row of rows) {
    if (!row.included) {
      continue
    }
    count++
    const { amount } = calculateAmount(row.amount)
    if (amount && row.type) {
      sums[row.type] += toCents(amount)
    } else {
      incomplete = true
    }
  }
  return { count, incomplete, expense: fromCents(sums.expense), income: fromCents(sums.income) }
}

/** Validate the entire selection before sending any writes. Only bill fields cross the API. */
export function prepareBills(rows: BillDraft[], categories: BillCategory[], editing: boolean) {
  const inputs: BillInput[] = []
  for (const [index, row] of rows.entries()) {
    if (!row.included) {
      continue
    }
    const { type, date, category, note, accountId, attachmentResourceIds } = row
    if (!type) {
      return { index, error: '请选择收入或支出' }
    }
    const { amount, error } = calculateAmount(row.amount)
    if (!amount) {
      return { index, error, focusAmount: true }
    }
    if (!categories.some((item) => item.id === category && item.type === type && (editing || item.active !== false))) {
      return { index, error: '请选择有效分类或先添加分类' }
    }
    if (!date || date < '1900-01-01' || date > '9999-12-31') {
      return { index, error: '请选择有效的记账日期' }
    }
    inputs.push({ type, category, amount, date, note: note.trim(), attachmentResourceIds: attachmentResourceIds ?? [], accountId: accountId || null })
  }
  if (!inputs.length) {
    return { index: 0, error: '请至少选择一笔账单' }
  }
  return { inputs }
}
