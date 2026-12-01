import type { CategoryRepository } from '@t-box/ledger-server/categories/repository'
import type { BillRepository } from '@t-box/ledger-server/repository'
import type { BillInput } from '@t-box/shared'
import type { FastifyServerOptions } from 'fastify'
import type { ConfigurationService } from './admin/service.js'
import type { ApplicationModule } from './agent/contracts.js'
import type { ChatProvider } from './chat/provider.js'
import type { SessionRepository } from './chat/session.js'
import type { PlatformService } from './platform/service.js'
import { randomUUID } from 'node:crypto'
import cors from '@fastify/cors'
import { ApplicationError } from '@t-box/app-server-sdk'
import { registerCalculator } from '@t-box/calculator-server'
import { registerCalendar } from '@t-box/calendar-server/routes'
import { apiErrorResponse } from '@t-box/errors'
import { parseCategoryInput } from '@t-box/ledger-server/categories/validation'
import { notFound } from '@t-box/ledger-server/errors'
import {
  parseBillInput,
  parseId,
  parseListFilters,
  parseSummaryQuery,
} from '@t-box/ledger-server/validation'
import { ApiError } from '@t-box/server-foundation/errors'
import { registerTime } from '@t-box/time-server/routes'
import Fastify, { LogController } from 'fastify'
import { registerAdmin } from './admin/routes.js'
import { ApplicationBuildImports } from './application-platform/build-import.js'
import { registerApplicationBuildImports } from './application-platform/import-routes.js'
import { registerNativeActions } from './application-platform/native-actions.js'
import { ApplicationPublishing } from './application-platform/publishing.js'
import { registerApplicationPlatform } from './application-platform/routes.js'
import { registerApplicationCatalogSocket } from './application-platform/socket.js'
import { registerBilling } from './billing/routes.js'
import { registerQuotaSocket } from './billing/socket.js'
import { ApplicationChatService as ChatService } from './bootstrap/chat.js'
import { UnconfiguredProvider } from './chat/provider.js'
import { registerChatSocket } from './chat/websocket.js'
import { settingNumber } from './configuration/defaults.js'
import { registerDesktop } from './desktop/routes.js'
import { ErrorCode } from './error-codes.js'
import { registerMemory } from './memory/routes.js'
import { MemoryWorker } from './memory/worker.js'
import { registerNotificationSocket } from './notifications/socket.js'
import { registerApplicationCatalog } from './platform/application-catalog.js'
import { registerPlatform } from './platform/routes.js'
import { registerLedgerSocket } from './platform/socket.js'
import { registerQrSocket } from './realtime/qr-socket.js'
import { registerApplicationFiles } from './resources/application-file-routes.js'
import { registerPrivateApplicationFiles } from './resources/private-file-routes.js'
import { registerResources } from './resources/routes.js'
import { registerCustomerSupport } from './support/routes.js'
import { registerTasks } from './tasks/routes.js'
import { TaskRecoveryWorker } from './tasks/worker.js'

export interface DependencyHealth {
  mysql: 'up' | 'down'
  redis: 'up' | 'down' | 'disabled'
}

export interface AppDependencies {
  trustedProxies?: string[]
  administration?: ConfigurationService
  platform?: PlatformService
  bills: BillRepository
  categories?: CategoryRepository
  health: () => Promise<DependencyHealth>
  close?: () => Promise<void>
  corsOrigins?: string[]
  adminOrigins?: string[]
  logger?: FastifyServerOptions['logger']
  disableRequestLogging?: boolean
  chatProvider?: ChatProvider
  chatSessions?: SessionRepository
  applicationModules?: ApplicationModule[]
  taskWorker?: boolean
}

export function createApp(deps: AppDependencies) {
  const app = Fastify({
    genReqId: () => randomUUID(),
    trustProxy: deps.trustedProxies ?? false,
    logger: deps.logger ?? false,
    logController: new LogController({
      disableRequestLogging: deps.disableRequestLogging ?? false,
    }),
    bodyLimit: 16 * 1024,
    requestTimeout: 15_000,
  })
  app.register(cors, {
    delegator: (request, callback) => {
      const admin = /^\/api\/v1\/admin(?:\/|$)/.test(request.url.split('?')[0]!)
      const origin = request.headers.origin
      const origins = (admin ? deps.adminOrigins : deps.corsOrigins) ?? ['*']
      const allowed = admin
        ? !!origin &&
        (origins.includes('*') ||
          origins.includes(origin) ||
          origin === `${request.protocol}://${request.host}`)
        : !!origin && (origin === 'tauri://localhost' || origins.includes('*') || origins.includes(origin))
      callback(null, {
        // Credentialed admin requests need an exact reflected origin, never a literal wildcard.
        origin:
          !admin && origins.includes('*') ? '*' : allowed ? origin : false,
        credentials: admin && allowed,
        methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
        exposedHeaders: ['X-Request-Id'],
      })
    },
  })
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
        await import('./configuration/defaults.js')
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
  app.addHook('onRequest', async (request, reply) => {
    reply.header('X-Request-Id', request.id)
  })
  app.addHook('onResponse', async (request, reply) => {
    if (reply.statusCode >= 500 && deps.platform?.operations) {
      await deps.platform.operations
        .record({
          kind: 'http_error',
          code: 'HTTP_SERVER_ERROR',
          requestId: request.id,
          httpStatus: reply.statusCode,
          durationMs: reply.elapsedTime,
        })
        .catch(() => {})
    }
  })
  registerChatSocket(app, chat, deps.corsOrigins, (scope, allowed) => {
    if (deps.platform) {
      registerQrSocket(scope, deps.platform, allowed)
      registerLedgerSocket(scope, deps.platform, allowed)
      if (deps.platform.applicationCatalogUpdates) {
        registerApplicationCatalogSocket(scope, deps.platform, allowed)
        registerQuotaSocket(scope, deps.platform, allowed)
        registerNotificationSocket(scope, deps.platform, allowed)
      }
    }
  })

  if (deps.administration) {
    registerAdmin(app, deps.administration, deps.platform, deps.adminOrigins)
    if (deps.platform?.applications) {
      registerApplicationBuildImports(
        app,
        deps.administration.store.source,
        new ApplicationBuildImports(
          deps.administration.store.source,
          new ApplicationPublishing(
            deps.administration.store.source,
            deps.platform.applications,
          ),
        ),
      )
    }
  }

  app.setErrorHandler((error, request, reply) => {
    if ((error as { code?: string }).code === 'ER_DUP_ENTRY') {
      const failure = ErrorCode.ALREADY_EXISTS(
        /\/categories(?:[/?]|$)/.test(request.url)
          ? '此收支类型下已存在同名分类'
          : '账号或该服务商下的模型已存在',
      )
      return reply.code(failure.statusCode).send(apiErrorResponse(failure))
    }
    if (error instanceof ApplicationError) {
      return reply
        .code(400)
        .send({ error: { code: error.code, message: error.message } })
    }
    if (error instanceof ApiError) {
      return reply.code(error.statusCode).send(apiErrorResponse(error))
    }
    const errorInfo = error as {
      statusCode?: number
      code?: string
      name?: string
    }
    if (errorInfo.statusCode && errorInfo.statusCode < 500) {
      const tooLarge = errorInfo.statusCode === 413
      // The framework owns transport statuses such as 415; retain its exact status.
      return reply
        .code(errorInfo.statusCode)
        .send(
          apiErrorResponse(
            tooLarge ? ErrorCode.PAYLOAD_TOO_LARGE() : ErrorCode.BAD_REQUEST(),
          ),
        )
    }
    // Avoid SQL text, connection configuration, and user content in server logs.
    request.log.error(
      { code: errorInfo.code ?? 'UNKNOWN', name: errorInfo.name },
      'Request failed',
    )
    const failure = ErrorCode.INTERNAL_ERROR()
    return reply.code(failure.statusCode).send(apiErrorResponse(failure))
  })
  app.setNotFoundHandler((_request, reply) => {
    const failure = ErrorCode.NOT_FOUND()
    return reply.code(failure.statusCode).send(apiErrorResponse(failure))
  })
  app.get('/api/v1/health', async (_request, reply) => {
    const dependencies = await deps.health()
    const status =
      dependencies.mysql === 'down'
        ? 'unavailable'
        : dependencies.redis === 'down'
          ? 'degraded'
          : 'ok'
    return reply
      .code(dependencies.mysql === 'up' ? 200 : 503)
      .send({ data: { status, dependencies } })
  })
  if (deps.platform) {
    if (deps.platform.applications) {
      registerNativeActions(app, deps.platform)
      registerApplicationPlatform(app, deps.platform.applications, (token) =>
        deps.platform!.identity.authenticate(token))
    }
    if (deps.platform.desktop) {
      registerDesktop(
        app,
        deps.platform.desktop,
        (token) => deps.platform!.identity.authenticate(token),
        new Set(chat.registry.manifests.map((m) => m.id)),
      )
    }
    registerPlatform(app, deps.platform)
    registerMemory(app, deps.platform)
    registerCalendar(app, deps.platform.calendar, async (token) => {
      const actor = await deps.platform!.identity.authenticate(token)
      await deps.platform!.applications?.assertActive(actor.user.id, 'calendar')
      return actor
    }, async (userId, from, to) => {
      const platform = deps.platform!
      try {
        await platform.applications.assertActive(userId, 'todo')
      } catch (error) {
        if ((error as { code?: string }).code === 'APP_NOT_INSTALLED') {
          return []
        }
        throw error
      }
      return platform.todo.agenda(platform.applications.subject(userId, 'todo'), from, to)
    })
    registerTime(app, deps.platform.time, async (token) => {
      const actor = await deps.platform!.identity.authenticate(token)
      await deps.platform!.applications?.assertActive(actor.user.id, 'time')
      return actor
    })
    registerCalculator(app, async (token) => {
      const actor = await deps.platform!.identity.authenticate(token)
      await deps.platform!.applications?.assertActive(
        actor.user.id,
        'calculator',
      )
      return actor
    })
    registerApplicationCatalog(app, chat.registry, (token) =>
      deps.platform!.identity.authenticate(token))
    registerBilling(app, deps.platform)
    registerCustomerSupport(app, deps.platform)
    registerResources(app, deps.platform)
    registerApplicationFiles(app, deps.platform)
    registerPrivateApplicationFiles(app, deps.platform)
    if (deps.platform.tasks) {
      registerTasks(app, deps.platform, chat.registry)
    }
  } else {
    const categories = () => {
      if (!deps.categories) {
        throw ErrorCode.CATEGORIES_UNAVAILABLE()
      }
      return deps.categories
    }
    app.get('/api/v1/categories', async () => ({
      data: await categories().list(),
    }))
    app.post('/api/v1/categories', async (request, reply) => {
      const category = await categories().create(
        parseCategoryInput(request.body),
      )
      return reply
        .code(201)
        .header('Location', `/api/v1/categories/${category.id}`)
        .send({ data: category })
    })
    app.get('/api/v1/bills', async (request) => {
      const filters = parseListFilters(request.query)
      const result = await deps.bills.list(filters)
      return {
        data: result.data,
        meta: {
          page: filters.page,
          pageSize: filters.pageSize,
          total: result.total,
        },
      }
    })
    app.get('/api/v1/bills/summary', async (request) => {
      return {
        data: await deps.bills.summary(parseSummaryQuery(request.query)),
      }
    })
    app.get<{ Params: { id: string } }>(
      '/api/v1/bills/:id',
      async (request) => {
        const bill = await deps.bills.get(parseId(request.params.id))
        if (!bill) {
          notFound()
        }
        return { data: bill }
      },
    )

    app.post('/api/v1/bills', async (request, reply) => {
      const input = parseBillInput(request.body) as BillInput
      await categories().validate(input)
      const bill = await deps.bills.create(input)
      return reply
        .code(201)
        .header('Location', `/api/v1/bills/${bill.id}`)
        .send({ data: bill })
    })
    app.patch<{ Params: { id: string } }>(
      '/api/v1/bills/:id',
      async (request) => {
        const id = parseId(request.params.id)
        const patch = parseBillInput(request.body, true)
        const current = await deps.bills.get(id)
        if (!current) {
          notFound()
        }
        const merged = { ...current, ...patch }
        await categories().validate(merged)
        // Write this coupled pair together, so concurrent partial updates cannot
        // produce an invalid type/category combination between validation and SQL.
        const changes =
          patch.type || patch.category
            ? { ...patch, type: merged.type, category: merged.category }
            : patch
        const bill = await deps.bills.update(id, changes)
        if (!bill) {
          notFound()
        }
        return { data: bill }
      },
    )

    app.delete<{ Params: { id: string } }>(
      '/api/v1/bills/:id',
      async (request, reply) => {
        const removed = await deps.bills.delete(parseId(request.params.id))
        if (!removed) {
          notFound()
        }
        return reply.code(204).send()
      },
    )
  }

  app.addHook('onClose', async () => {
    clearInterval(recoveryTimer)
    await worker?.stopScheduling()
    await memoryWorker?.stop()
    await chat.close()
    await worker?.drain()
    await deps.close?.()
  })
  return app
}
