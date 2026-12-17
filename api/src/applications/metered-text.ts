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
) {
  if (!services.configuration) {
    throw ErrorCode.AI_NOT_CONFIGURED()
  }
  const model = await new DatabaseChatProvider(services.configuration, services.billing, services.concurrency).forRun({ supportsVision: input.supportsVision })
  let output = ''
  await model.next({
    history: [{ role: 'user', content: input.content }],
    instructions: input.instructions,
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
  return output
}
