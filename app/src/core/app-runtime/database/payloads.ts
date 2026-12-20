import type { DatabasePayload } from '@t-box/app-sdk'
import { SdkErrorCode } from '@t-box/app-sdk'

// Large immutable content and small mutable indexes share one IDB transaction.
// Only the index and sizes are cloned on a normal collection query.
export const payloadQuota = 128 * 1024 * 1024
const batchLimit = 1024 * 1024
const validId = (v: unknown): v is string => typeof v === 'string' && /^[\w.-]{1,128}$/.test(v)
export function payloadId(id: unknown) {
  if (!validId(id)) {
    throw SdkErrorCode.INVALID_ARGUMENTS()
  }
  return id
}
export function parsePayloads(value: unknown) {
  if (!Array.isArray(value) || !value.length || value.length > 32) {
    throw SdkErrorCode.INVALID_ARGUMENTS()
  }
  const result = new Map<string, { size: number, data: string | null }>()
  let sum = 0
  const encoder = new TextEncoder()
  for (const entry of value as DatabasePayload[]) {
    if (
      !entry ||
      !validId(entry.id) ||
      result.has(entry.id) ||
      (entry.data !== null && typeof entry.data !== 'string')
    ) {
      throw SdkErrorCode.INVALID_ARGUMENTS()
    }
    if (entry.data && entry.data.length > batchLimit) {
      throw SdkErrorCode.INVALID_ARGUMENTS()
    }
    const size = entry.data === null ? 0 : encoder.encode(entry.data).byteLength
    sum += size
    if (sum > batchLimit) {
      throw SdkErrorCode.INVALID_ARGUMENTS()
    }
    result.set(entry.id, { size, data: entry.data })
  }
  return result
}
export function applyPayloads(
  db: { payloads?: Map<string, number> },
  usage: { payloadBytes?: number },
  payloads: ReturnType<typeof parsePayloads>,
  write: (id: string, data: string | null) => void,
) {
  const sizes = db.payloads ?? new Map<string, number>()
  let count = sizes.size
  let bytes = usage.payloadBytes ?? 0
  for (const [id, { size, data }] of payloads) {
    bytes += size - (sizes.get(id) ?? 0)
    count += Number(data !== null) - Number(sizes.has(id))
  }
  if (count > 10000 || bytes > payloadQuota) {
    throw SdkErrorCode.DATABASE_QUOTA()
  }
  // Validate the whole batch before enqueueing writes or changing counters.
  for (const [id, { data }] of payloads) {
    write(id, data)
  }
  for (const [id, { data, size }] of payloads) {
    if (data === null) {
      sizes.delete(id)
    } else {
      sizes.set(id, size)
    }
  }
  db.payloads = sizes
  usage.payloadBytes = bytes
}
