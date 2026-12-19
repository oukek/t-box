import type { CalculationInput, CalculationResult } from './types.js'
import { createApplicationRequestId } from '@t-box/app-contracts'
import { calculatorCatalog } from './catalog.js'

export const historyKey = 'calculator.history.v1'
export const historyLimit = 20
export interface CalculationHistory {
  id: string
  input: CalculationInput
  result: CalculationResult
  time: string
}

export function historyRecord(input: CalculationInput, result: CalculationResult): CalculationHistory {
  return { id: createApplicationRequestId(), input, result, time: new Date().toISOString() }
}

function validHistoryRecord(item: CalculationHistory): boolean {
  if (!item || typeof item.id !== 'string' || item.id.length > 128 || typeof item.time !== 'string' ||
    !Number.isFinite(Date.parse(item.time)) || !calculatorCatalog.some((entry) => entry.id === item.input?.kind)) {
    return false
  }
  const { kind, values } = item.input
  const result = item.result
  if (!values || typeof values !== 'object' || Array.isArray(values) ||
    !Object.values(values).every((field) => field === null || typeof field === 'string') ||
    typeof result?.title !== 'string' || !Array.isArray(result.items) || !result.items.length ||
    !result.items.every((row) => row && typeof row.label === 'string' && typeof row.value === 'string')) {
    return false
  }
  if (kind !== 'basic' && kind !== 'scientific') {
    return true
  }
  const answer = result.items[0]!.value
  return typeof values.expression === 'string' && values.expression.length <= 2000 &&
    !!answer.trim() && answer.length <= 32 && Number.isFinite(Number(answer))
}

export function calculationHistory(value: unknown): CalculationHistory[] {
  return Array.isArray(value) ? value.filter(validHistoryRecord).slice(0, historyLimit) : []
}

export function latestAnswer(records: CalculationHistory[]) {
  return records.find((item) => ['scientific', 'basic'].includes(item.input.kind) &&
    Number.isFinite(Number(item.result.items[0]?.value)))?.result.items[0]?.value ?? '0'
}
