import type {
  Bill,
  BillCategory,
  BillInput,
  BillListResponse,
  BillSummary,
  LedgerBatchResult,
  RecognizedBills,
} from '@t-box/ledger-contracts'
import { request } from '../sdk'

/** A timeout or gateway failure may hide a completed, billable request. Replay its key first. */
export function recognitionAttemptEnded(cause: unknown): boolean {
  const { status, code } = (cause ?? {}) as { status?: number, code?: string }
  return status !== undefined && status >= 400 && status < 500 && status !== 408 && code !== 'RECOGNITION_PENDING'
}

export const createLedgerApi = (ledgerId: string) => {
  const base = `/ledgers/${encodeURIComponent(ledgerId)}`
  return {
    categories(signal?: AbortSignal) {
      return request<{ data: BillCategory[] }>(`${base}/categories`, {
        signal,
      })
    },
    list(params: URLSearchParams, signal: AbortSignal) {
      return request<BillListResponse>(`${base}/bills?${params}`, { signal })
    },
    summary(month: string, signal: AbortSignal) {
      return request<{ data: BillSummary }>(
        `${base}/bills/summary?month=${encodeURIComponent(month)}`,
        { signal },
      )
    },
    recognize(input: { text: string } | { resourceId: string }, key: string, signal: AbortSignal) {
      return request<{ data: RecognizedBills }>(`${base}/bills/recognize`, {
        method: 'POST',
        body: JSON.stringify(input),
        headers: { 'Idempotency-Key': key },
        signal,
      })
    },
    createBatch(inputs: BillInput[], key: string) {
      return request<{ data: LedgerBatchResult }>(`${base}/batch`, {
        method: 'POST',
        body: JSON.stringify({ items: inputs.map((input) => ({ kind: 'bill', input })) }),
        headers: { 'Idempotency-Key': key },
      })
    },
    create(input: BillInput, key: string) {
      return request<{ data: Bill }>(`${base}/bills`, {
        method: 'POST',
        body: JSON.stringify(input),
        headers: { 'Idempotency-Key': key },
      })
    },
    update(id: string, input: BillInput, key: string) {
      return request<{ data: Bill }>(
        `${base}/bills/${encodeURIComponent(id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify(input),
          headers: { 'Idempotency-Key': key },
        },
      )
    },
    remove(id: string) {
      return request<void>(`${base}/bills/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      })
    },
  }
}
