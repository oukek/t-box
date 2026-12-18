import type { CreativeServices } from '@t-box/server-foundation/creative-services'
import type { ConfigurationService } from '../admin/service.js'
import type { ProviderConcurrency } from '../billing/concurrency.js'
import type { BillingService } from '../billing/service.js'
import { DatabaseChatProvider } from '../admin/runtime.js'
import { ErrorCode } from '../error-codes.js'

/** Generic structured/text model execution through the same routing, billing and audit decorators. */
export async function meteredApplicationText(
  services: { configuration?: ConfigurationService, billing: BillingService, concurrency: ProviderConcurrency },
  identity: { userId: string, appId: string, operationId: string },
  input: Parameters<CreativeServices['text']>[0],
  signal: AbortSignal,
  outputTokenBudget?: number,
  completeDocument = false,
) {
  if (!services.configuration) {
    throw ErrorCode.AI_NOT_CONFIGURED()
  }
  const model = await new DatabaseChatProvider(services.configuration, services.billing, services.concurrency).forRun({ supportsVision: input.supportsVision })
  let output = ''
  const turn = await model.next({
    history: [{ role: 'user', content: input.content }],
    instructions: input.instructions,
    completeDocument,
    confidentialInstructions: [input.instructions],
    tools: [],
    signal,
    onDelta: (value) => {
      output += value
    },
    localDate: new Date().toISOString().slice(0, 10),
    ...(outputTokenBudget ? { outputTokenBudget } : {}),
    execution: { operationId: identity.operationId, userId: identity.userId, agentId: identity.appId, purpose: 'response' },
  })
  // Some Responses-compatible gateways return only the final assistant message.
  // Both channels have already passed the same disclosure filter.
  const completed = turn.output.flatMap((item) => {
    if (!('role' in item) || item.role !== 'assistant') {
      return []
    }
    return typeof item.content === 'string' ? [item.content] : item.content.flatMap((part) => part.type === 'output_text' ? [part.text] : [])
  }).join('\n')
  return completed.trim() ? completed : output
}
