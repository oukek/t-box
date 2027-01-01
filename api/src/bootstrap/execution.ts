import type { FastifyInstance } from 'fastify'
import type { AppDependencies } from '../app.js'
import { UnconfiguredProvider } from '../chat/provider.js'
import { settingNumber } from '../configuration/defaults.js'
import { MemoryWorker } from '../memory/worker.js'
import { TaskRecoveryWorker } from '../tasks/worker.js'
import { ApplicationChatService as ChatService } from './chat.js'

/** Shared execution lifecycle; the dedicated worker never registers HTTP routes. */
export function registerExecution(app: FastifyInstance, deps: AppDependencies) {
  let recoveryTimer: ReturnType<typeof setInterval> | undefined
  if (deps.platform?.tasks) {
    app.addHook('onReady', async () => {
      await deps.platform!.applications?.initialize()
      await deps.platform!.applications?.recover()
      await deps.platform!.tasks.recover()
      recoveryTimer = setInterval(() => {
        void deps.platform!.tasks.recover().catch(() => {})
        void deps
          .platform!
          .notifications
          .recover()
          .catch(() =>
            app.log.warn(
              { code: 'NOTIFICATION_RECOVERY_FAILED' },
              'Inbox delivery will retry',
            ),
          )
        void deps.platform!.billing.recover().catch(() => {})
        void deps
          .platform!
          .privateFiles
          .purgeDrafts()
          .catch(() =>
            app.log.warn(
              { code: 'PRIVATE_MEDIA_PURGE_FAILED' },
              'Private draft cleanup will retry',
            ),
          )
        void deps
          .platform!
          .resources
          .purgeDeleted()
          .catch(() =>
            app.log.warn(
              { code: 'RESOURCE_PURGE_FAILED' },
              'Private resource deletion will retry',
            ),
          )
        void deps
          .platform!
          .refunds
          .recover()
          .catch(() =>
            app.log.warn(
              { code: 'REFUND_RECOVERY_FAILED' },
              'Refund reconciliation failed',
            ),
          )
        void deps
          .platform!
          .paymentReconciliation
          .recover()
          .catch(() =>
            app.log.warn(
              { code: 'STATEMENT_RECOVERY_FAILED' },
              'Merchant statement reconciliation failed',
            ),
          )
        void deps.platform!.applications?.recover().catch(() => {})
      }, 30_000)
      recoveryTimer.unref()
    })
  }
  const chat = new ChatService({
    provider: deps.chatProvider ?? new UnconfiguredProvider(),
    bills: deps.bills,
    categories: deps.categories,
    platform: deps.platform,
    sessions: deps.chatSessions,
    modules: deps.applicationModules,
    workflow: deps.administration?.workflow,
    configuration: deps.administration?.configuration,
    capabilityLoading: 'deferred',
    onRunError: (error) => {
      app.log.warn(error, 'Agent run interrupted')
      if (
        !['SERVER_SHUTDOWN', 'CLIENT_REQUIRED', 'RUN_CANCELLED'].includes(
          error.code,
        )
      ) {
        void deps.platform?.operations
          ?.record({
            kind: 'task_error',
            code: error.code,
            taskId: error.runId,
            requestId: error.requestId,
            stage: error.stage,
            agentId: error.agentId,
            httpStatus: error.diagnostics?.httpStatus,
            providerRequestId: error.diagnostics?.providerRequestId,
          })
          .catch(() =>
            app.log.warn(
              { code: 'OPERATIONS_WRITE_FAILED' },
              'Operational event not saved',
            ),
          )
      }
    },
  })
  const worker =
    deps.taskWorker && deps.platform?.tasks
      ? new TaskRecoveryWorker(
          deps.platform.tasks,
          chat,
          async () =>
            settingNumber(
              await deps.administration?.configuration.snapshot(),
              'ai.worker.concurrency',
              2,
            ),
          (code, taskId) => {
            app.log.warn({ code, taskId }, 'Background task recovery paused')
            void deps.platform?.operations
              .record({ kind: 'recovery_error', code, taskId })
              .catch(() => {})
          },
        )
      : undefined
  if (deps.administration) {
    app.addHook('onReady', async () => {
      const { platformDefinitions } =
        await import('../configuration/defaults.js')
      await deps.administration!.configuration.register(platformDefinitions)
    })
  }
  app.addHook('onReady', async () => worker?.start())
  const memoryWorker =
    deps.taskWorker && deps.platform?.memory && deps.chatProvider
      ? new MemoryWorker(
          deps.platform.memory,
          deps.chatProvider,
          deps.administration?.configuration,
          (code, id) =>
            app.log.warn({ code, jobId: id }, 'Memory extraction paused'),
        )
      : undefined
  app.addHook('onReady', async () => memoryWorker?.start())
  app.addHook('onClose', async () => {
    clearInterval(recoveryTimer)
    await worker?.stopScheduling()
    await memoryWorker?.stop()
    await chat.close()
    await worker?.drain()
    await deps.close?.()
  })
  return chat
}
