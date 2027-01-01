import type { CategoryRepository } from '@t-box/ledger-server/categories/repository'
import type { BillRepository } from '@t-box/ledger-server/repository'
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
import { registerStandaloneLedger } from '@t-box/ledger-server'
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
import { registerExecution } from './bootstrap/execution.js'
import { registerChatSocket } from './chat/websocket.js'
import { registerDesktop } from './desktop/routes.js'
import { ErrorCode } from './error-codes.js'
import { registerMemory } from './memory/routes.js'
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
  const chat = registerExecution(app, deps)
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
    registerStandaloneLedger(app, deps, () => ErrorCode.CATEGORIES_UNAVAILABLE())
  }

  return app
}
