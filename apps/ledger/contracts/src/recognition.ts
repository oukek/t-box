/** Recognition produces reviewable drafts only. Saving requires user confirmation. */
export interface RecognizedBillDraft {
  type: 'income' | 'expense' | null
  amount: string | null
  date: string | null
  categoryId: string | null
  categoryLabel: string | null
  groupId: string | null
  groupLabel: string | null
  note: string
  warnings: string[]
}

export interface RecognizedBills {
  drafts: RecognizedBillDraft[]
}
