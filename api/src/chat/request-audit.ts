import type { ProviderInput } from './provider.js'

/** Capture only the provider body, before the SDK adds authentication headers. */
export async function captureModelRequest<T>(input: Pick<ProviderInput, 'auditRequest'>, body: T): Promise<T> {
  await input.auditRequest?.(body)
  return body
}
