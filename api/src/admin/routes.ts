import type { FastifyInstance } from 'fastify'
import type { PlatformService } from '../platform/service.js'
import type { ConfigurationService } from './service.js'
import { createHash, timingSafeEqual } from 'node:crypto'
import { registerHolidayAdministration } from '@t-box/calendar-server/holiday-admin-routes'
import { registerLedgerCategoryAdministration } from '@t-box/ledger-server/categories/admin-routes'
import { CategoryPresetAdministration } from '@t-box/ledger-server/categories/administration'
import { parseId } from '@t-box/server-foundation/validation'
import { registerApplicationPublishing } from '../application-platform/admin-routes.js'
import { ApplicationPublishing } from '../application-platform/publishing.js'
import { ErrorCode } from '../error-codes.js'
import { requestKey } from '../payments/service.js'
import { MAX_PROMOTION_IMAGE_SIZE } from '../promotions/creatives.js'
import { PromotionPoster } from '../promotions/poster.js'
import { emptyPromotionMetrics } from '../promotions/service.js'
import { desktopTrialUrl, listDesktopCandidates, publishDesktop } from '../system-releases/desktop-candidates.js'
import { desktopUiTrial } from '../system-releases/desktop-ui-trial.js'
import { listWebCandidates, promoteWebCandidate } from '../system-releases/web-candidates.js'
import { AdminAuth, cookie, sessionToken } from './auth.js'
import { hashPassword } from './crypto.js'
import { bad, body, enabled, password, text } from './validation.js'

export function registerAdmin(
  app: FastifyInstance,
  service: ConfigurationService,
  platform?: PlatformService,
  origins: readonly string[] = ['*'],
) {
  const auth = new AdminAuth(service.store)
  app.register(
    async (scope) => {
      scope.addHook('onRequest', async (request, reply) => {
        reply.header('Cache-Control', 'no-store')
        const origin = request.headers.origin
        if (
          origin &&
          !origins.includes('*') &&
          !origins.includes(origin) &&
          origin !== `${request.protocol}://${request.host}`
        ) {
          throw ErrorCode.ADMIN_ORIGIN_REJECTED()
        }
        if (
          !['GET', 'HEAD', 'OPTIONS'].includes(request.method) &&
          request.headers['x-admin-request'] !== '1'
        ) {
          throw ErrorCode.CSRF_REJECTED()
        }
      })
      scope.post('/session', async (request, reply) => {
        const result = await auth.login(request.body, request.ip)
        reply.header('Set-Cookie', cookie(result.token))
        return { data: result.user }
      })
      if (platform?.paymentConfiguration) {
        scope.post('/payments/wechat/export', async (request, reply) => {
          const key = process.env.WECHAT_CONFIG_EXPORT_KEY || ''
          // A separate server-only credential enables repeatable CLI exports.
          if (Buffer.byteLength(key) < 32) {
            return reply.code(404).send({ message: '配置导出未启用' })
          }
          const authorization = request.headers.authorization || ''
          const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : ''
          const hash = (value: string) => createHash('sha256').update(value).digest()
          if (!token || !timingSafeEqual(hash(token), hash(key))) {
            throw ErrorCode.UNAUTHENTICATED('配置导出密钥无效')
          }
          reply.header('Content-Disposition', 'attachment; filename="wechat-payment-config.json"')
          return { data: await platform.paymentConfiguration!.runtime() }
        })
      }
      scope.register(async (secure) => {
        secure.addHook('preHandler', async (request) => {
          await auth.authenticate(sessionToken(request))
        })
        secure.get('/desktop-releases', async () => ({ data: await listDesktopCandidates(service.store.source) }))
        secure.get<{ Params: { build: string }, Querystring: { arch?: string } }>('/desktop-releases/:build/ui-trial', async (r, reply) => {
          const archive = await desktopUiTrial(service.store.source, r.params.build, undefined, r.query.arch)
          return reply.type('application/zip').header('Content-Disposition', 'attachment; filename="Tbox-ui-trial.zip"').send(archive)
        })
        secure.get<{ Params: { build: string }, Querystring: { arch?: string } }>('/desktop-releases/:build/trial', async (r) => ({
          data: { url: await desktopTrialUrl(service.store.source, r.params.build, undefined, r.query.arch) },
        }))
        secure.post<{ Params: { build: string }, Body: { expected: string | null, notes?: string } }>('/desktop-releases/:build/publish', async (r) => {
          const actor = await auth.authenticate(sessionToken(r))
          return { data: await publishDesktop(service.store.source, r.params.build, r.body?.expected, actor.id, r.body?.notes) }
        })
        secure.get('/system-releases', async () => ({ data: await listWebCandidates(service.store.source) }))
        secure.post<{ Params: { build: string }, Body: { expected: string | null, notes?: string } }>('/system-releases/:build/publish', async (r) => {
          const actor = await auth.authenticate(sessionToken(r))
          return { data: await promoteWebCandidate(service.store.source, r.params.build, r.body?.expected, actor.id, r.body?.notes) }
        })
        secure.get('/session', async (request) => ({
          data: await auth.authenticate(sessionToken(request)),
        }))
        secure.delete('/session', async (request, reply) => {
          await auth.logout(sessionToken(request))
          reply.header('Set-Cookie', cookie('', 0)).code(204).send()
        })
        secure.patch('/password', async (request, reply) => {
          const user = await auth.authenticate(sessionToken(request))
          await auth.changePassword(user.id, request.body)
          reply.header('Set-Cookie', cookie('', 0)).code(204).send()
        })
        if (platform) {
          const promotionPosters = new PromotionPoster(platform.promotions.creatives)
          secure.get('/promotions/creatives', async () => ({ data: await platform.promotions.creatives.read() }))
          secure.put('/promotions/creatives', async (r) => ({ data: await platform.promotions.creatives.save(r.body, (await auth.authenticate(sessionToken(r))).id) }))
          secure.post('/promotions/creatives/preview', async (r, reply) => {
            const settings = await platform.promotions.creatives.resolve(r.body)
            const account = await platform.wechatLogin?.configuration.view()
            const url = new URL('/', account?.frontendUrl || 'https://tboxos.cn')
            return reply.type('image/png').send(await promotionPosters.render(url.href, settings))
          })
          secure.register(async (uploads) => {
            uploads.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: MAX_PROMOTION_IMAGE_SIZE }, (_r, bytes, done) => done(null, bytes))
            uploads.post<{ Params: { kind: string } }>('/promotions/images/:kind', { bodyLimit: MAX_PROMOTION_IMAGE_SIZE, onRequest: async (r) => {
              await auth.authenticate(sessionToken(r))
            } }, async (r) => {
              if (!Buffer.isBuffer(r.body) || !['thumbnail', 'poster'].includes(r.params.kind)) {
                throw ErrorCode.PROMOTION_IMAGE_INVALID()
              }
              const actor = await auth.authenticate(sessionToken(r))
              return { data: await platform.promotions.creatives.upload(r.body, r.params.kind as 'thumbnail' | 'poster', actor.id) }
            })
          })
          secure.get('/promotions/channels', async (r) => ({ data: await platform.promotions.channels(r.query) }))
          secure.post('/promotions/channels', async (r) => ({ data: await platform.promotions.saveChannel(r.body) }))
          secure.patch<{ Params: { id: string } }>('/promotions/channels/:id', async (r) => ({ data: await platform.promotions.saveChannel(r.body, parseId(r.params.id)) }))
          secure.get('/auth/review-accounts', async () => ({ data: await platform.phoneLogin.reviews.list() }))
          secure.post('/auth/review-accounts', async (request) => ({ data: await platform.phoneLogin.reviews.create(request.body, (await auth.authenticate(sessionToken(request))).id) }))
          secure.patch<{ Params: { id: string } }>('/auth/review-accounts/:id', async (request) => ({ data: await platform.phoneLogin.reviews.update(parseId(request.params.id), request.body, (await auth.authenticate(sessionToken(request))).id) }))
          secure.get('/auth/phone', async () => ({ data: await platform.phoneConfiguration.view() }))
          secure.patch('/auth/phone', async (request) => ({ data: await platform.phoneConfiguration.save(request.body, (await auth.authenticate(sessionToken(request))).id) }))
          if (platform.wechatLogin) {
            secure.get('/auth/wechat', async () => ({ data: await platform.wechatLogin!.configuration.view() }))
            secure.patch('/auth/wechat', async (request) => {
              const actor = await auth.authenticate(sessionToken(request))
              return { data: await platform.wechatLogin!.configuration.save(request.body, actor.id) }
            })
          }
          secure.get('/operations', async () => ({
            data: await platform.operations.overview(),
          }))
          secure.get('/operations/tasks', async (r) => ({
            data: await platform.operations.tasks(r.query),
          }))
          secure.get('/operations/calls', async (r) => ({
            data: await platform.operations.calls(r.query),
          }))
          secure.get<{ Params: { id: string } }>(
            '/operations/calls/:id',
            async (r) => ({
              data: await platform.operations.call(parseId(r.params.id)),
            }),
          )
          secure.get('/operations/events', async () => ({
            data: await platform.operations.events(),
          }))
          secure.get<{ Params: { id: string } }>(
            '/operations/tasks/:id',
            async (r) => ({
              data: await platform.operations.task(parseId(r.params.id)),
            }),
          )
          registerLedgerCategoryAdministration(
            secure,
            new CategoryPresetAdministration(service.store.source),
            (r) => auth.authenticate(sessionToken(r)),
          )
          registerHolidayAdministration(
            secure,
            platform.calendar.holidays,
            (r) => auth.authenticate(sessionToken(r)),
          )
          secure.get('/application-market/settings', async () => ({ data: await platform.applications.marketPolicy.read() }))
          secure.get('/host/downloads', async () => ({ data: await platform.applications.downloads.read() }))
          secure.patch('/host/downloads', async (r) => ({ data: await platform.applications.downloads.save(r.body, (await auth.authenticate(sessionToken(r))).id) }))
          secure.patch('/application-market/settings', async (r) => ({ data: await platform.applications.marketPolicy.save(r.body, (await auth.authenticate(sessionToken(r))).id) }))
          registerApplicationPublishing(
            secure,
            new ApplicationPublishing(
              service.store.source,
              platform.applications,
            ),
            (r) => auth.authenticate(sessionToken(r)),
          )
          secure.get('/billing/packages', async () => ({
            data: await platform.billing.catalog.list(),
          }))
          secure.post('/billing/packages', async (r) => ({
            data: await platform.billing.catalog.save(r.body),
          }))
          secure.patch<{ Params: { id: string } }>(
            '/billing/packages/:id',
            async (r) => {
              const input = body(r.body, ['draft', 'revision'])
              return {
                data: await platform.billing.catalog.save(
                  input.draft,
                  parseId(r.params.id),
                  Number(input.revision),
                ),
              }
            },
          )
          secure.post<{ Params: { id: string } }>(
            '/billing/packages/:id/publish',
            async (r) => {
              const input = body(r.body, ['revision'])
              await platform.billing.catalog.publish(
                parseId(r.params.id),
                Number(input.revision),
              )
              return { data: await platform.billing.catalog.list() }
            },
          )
          secure.patch<{ Params: { id: string } }>('/billing/packages/:id/availability', async (r) => {
            const input = body(r.body, ['enabled', 'revision'])
            await platform.billing.catalog.setAvailability(parseId(r.params.id), Number(input.revision), input.enabled as boolean)
            return { data: await platform.billing.catalog.list() }
          })
          secure.get('/billing/tariff', async () => ({
            data: await platform.billing.catalog.tariff(),
          }))
          secure.put('/billing/tariff', async (r) => {
            const actor = await auth.authenticate(sessionToken(r))
            const input = body(r.body, ['configuration', 'version'])
            return {
              data: await platform.billing.catalog.publishTariff(
                input.configuration,
                Number(input.version),
                actor.id,
              ),
            }
          })
          secure.get('/support', async () => ({
            data: await platform.support.configuration(),
          }))
          secure.patch('/support', async (request) => {
            const actor = await auth.authenticate(sessionToken(request))
            return {
              data: await platform.support.save(request.body, actor.id),
            }
          })
          if (platform.paymentConfiguration) {
            secure.get('/payments/wechat', async () => ({
              data: await platform.paymentConfiguration!.view(),
            }))
            secure.patch(
              '/payments/wechat',
              { bodyLimit: 64 * 1024 },
              async (r) => {
                const actor = await auth.authenticate(sessionToken(r))
                await platform.paymentConfiguration!.save(r.body, actor.id)
                return { data: await platform.paymentConfiguration!.view() }
              },
            )
          }

          secure.get('/billing/users', async (r) => {
            const query = r.query as { search?: unknown }
            const search =
              query.search === undefined || query.search === ''
                ? ''
                : text(query.search, '搜索内容', 64)
            const users = await platform.billing.users(search)
            const metrics = await platform.promotions.forUsers(users.map((user) => user.id))
            return { data: users.map((user) => ({ ...user, promotion: metrics.get(user.id) ?? emptyPromotionMetrics() })) }
          })
          secure.get<{ Params: { id: string } }>(
            '/billing/users/:id/usage',
            async (r) => ({
              data: await platform.billing.records(parseId(r.params.id)),
            }),
          )
          secure.get<{ Params: { id: string } }>(
            '/billing/users/:id/entries',
            async (r) => ({
              data: await platform.billing.entries(parseId(r.params.id)),
            }),
          )
          secure.patch<{ Params: { id: string } }>(
            '/billing/users/:id',
            async (r) => {
              const input = body(r.body, ['mode', 'reason'])
              if (input.mode !== 'charge' && input.mode !== 'record_only') {
                bad('扣费模式无效')
              }
              const actor = await auth.authenticate(sessionToken(r))
              await platform.billing.setMode(
                parseId(r.params.id),
                input.mode as 'charge' | 'record_only',
                actor.id,
                text(input.reason, '调整原因', 200),
              )
              return {
                data: await platform.billing.wallet(parseId(r.params.id)),
              }
            },
          )
          secure.post<{ Params: { id: string } }>(
            '/billing/users/:id/grants',
            async (r) => {
              const input = body(r.body, ['amount', 'reason', 'validDays'])
              const actor = await auth.authenticate(sessionToken(r))
              await platform.billing.grant(
                parseId(r.params.id),
                input.amount as string,
                requestKey(r.headers['idempotency-key']),
                text(input.reason, '赠送原因', 200),
                actor.id,
                Number(input.validDays ?? 180),
              )
              return {
                data: await platform.billing.wallet(parseId(r.params.id)),
              }
            },
          )
          secure.post<{ Params: { id: string, usageId: string } }>(
            '/billing/users/:id/usage/:usageId/release',
            async (r) => {
              const input = body(r.body, ['reason'])
              const actor = await auth.authenticate(sessionToken(r))
              await platform.billing.release(
                parseId(r.params.id),
                parseId(r.params.usageId),
                actor.id,
                text(input.reason, '核对原因', 200),
              )
              return {
                data: await platform.billing.wallet(parseId(r.params.id)),
              }
            },
          )
          secure.post<{ Params: { id: string, usageId: string } }>(
            '/billing/users/:id/usage/:usageId/settle',
            async (r) => {
              const input = body(r.body, ['reason'])
              const actor = await auth.authenticate(sessionToken(r))
              await platform.billing.resolve(
                parseId(r.params.id),
                parseId(r.params.usageId),
                actor.id,
                text(input.reason, '核对原因', 200),
              )
              return {
                data: await platform.billing.wallet(parseId(r.params.id)),
              }
            },
          )
          secure.get('/payments/orders', async () => ({
            data: await platform.payments.adminList(),
          }))
          secure.get('/payments/refunds', async () => ({
            data: await platform.refunds.list(),
          }))
          secure.get('/payments/reconciliations', async () => ({
            data: await platform.paymentReconciliation.list(),
          }))
          secure.post('/payments/reconciliations', async (r) => {
            const input = body(r.body, ['day'])
            return {
              data: await platform.paymentReconciliation.run(
                text(input.day, '账单日期', 10),
              ),
            }
          })
          secure.post<{ Params: { id: string } }>(
            '/payments/orders/:id/refunds',
            async (r) => {
              const actor = await auth.authenticate(sessionToken(r))
              const input = body(r.body, ['reason'])
              return {
                data: await platform.refunds.create(
                  parseId(r.params.id),
                  actor.id,
                  text(input.reason, '退款原因', 80),
                  requestKey(r.headers['idempotency-key']),
                ),
              }
            },
          )
          secure.post<{ Params: { id: string } }>(
            '/payments/refunds/:id/reconcile',
            async (r) => {
              const id = parseId(r.params.id)
              await platform.refunds.process(id)
              return { data: await platform.refunds.get(id) }
            },
          )
          secure.get('/payments/capabilities', async () => ({
            data: await platform.payments.capabilities(),
          }))
          secure.post<{ Params: { id: string } }>(
            '/payments/orders/:id/reconcile',
            async (r) => ({
              data: await platform.payments.reconcile(parseId(r.params.id)),
            }),
          )
        }
        secure.get('/providers', async () => ({
          data: await service.store.providers(),
        }))
        secure.get('/configuration', async () => ({
          data: await service.configuration.view(),
        }))
        secure.get<{ Params: { key: string } }>(
          '/configuration/:key/history',
          async (r) => ({
            data: await service.configuration.history(r.params.key),
          }),
        )
        secure.patch<{ Params: { key: string } }>(
          '/configuration/:key',
          { bodyLimit: 64 * 1024 },
          async (r) => {
            const actor = await auth.authenticate(sessionToken(r))
            return {
              data: await service.configuration.save(
                r.params.key,
                r.body,
                actor.id,
              ),
            }
          },
        )
        secure.post('/providers', async (request, reply) =>
          reply
            .code(201)
            .send({ data: { id: await service.saveProvider(request.body) } }))
        secure.patch<{ Params: { id: string } }>(
          '/providers/:id',
          async (request) => ({
            data: {
              id: await service.saveProvider(
                request.body,
                parseId(request.params.id),
              ),
            },
          }),
        )
        secure.get<{ Params: { id: string } }>(
          '/providers/:id/models',
          async (request) => ({
            data: await service.remoteModels(parseId(request.params.id)),
          }),
        )
        secure.delete<{ Params: { id: string } }>(
          '/providers/:id',
          async (request, reply) => {
            await service.remove('providers', parseId(request.params.id))
            reply.code(204).send()
          },
        )
        secure.get('/models', async () => ({
          data: await service.store.models(),
        }))
        secure.post('/models', async (request, reply) =>
          reply
            .code(201)
            .send({ data: { id: await service.saveModel(request.body) } }))
        secure.patch<{ Params: { id: string } }>(
          '/models/:id',
          async (request) => ({
            data: {
              id: await service.saveModel(
                request.body,
                parseId(request.params.id),
              ),
            },
          }),
        )
        secure.delete<{ Params: { id: string } }>(
          '/models/:id',
          async (request, reply) => {
            await service.remove('models', parseId(request.params.id))
            reply.code(204).send()
          },
        )
        secure.post<{ Params: { id: string } }>(
          '/models/:id/test',
          async (request) => ({
            data: await service.testModel(parseId(request.params.id)),
          }),
        )
        secure.get('/workflow', async () => ({
          data: await service.workflow.snapshot(),
        }))
        secure.get('/workflow/defaults', async () => ({
          data: service.workflow.defaults(),
        }))
        secure.patch('/workflow', { bodyLimit: 64 * 1024 }, async (request) => {
          const actor = await auth.authenticate(sessionToken(request))
          return { data: await service.workflow.save(request.body, actor.id) }
        })
        secure.get('/settings', async () => ({
          data: await service.store.settings(),
        }))
        secure.patch('/settings', async (request) => ({
          data: await service.selectModel(request.body),
        }))
        secure.get('/users', async () => ({
          data: await service.store.users(),
        }))
        secure.post('/users', async (request, reply) => {
          const input = body(request.body, ['username', 'password'])
          const username = text(input.username, '账号', 64)
          if (!/^[\w.-]{3,64}$/.test(username)) {
            bad('账号仅支持 3–64 位字母、数字、下划线、点和短横线')
          }
          const id = await service.store.createUser(
            username,
            await hashPassword(password(input.password)),
          )
          return reply.code(201).send({ data: { id } })
        })
        secure.patch<{ Params: { id: string } }>(
          '/users/:id',
          async (request, reply) => {
            const id = parseId(request.params.id)
            const input = body(request.body, ['enabled'])
            const active = enabled(input.enabled)
            const current = await auth.authenticate(sessionToken(request))
            if (id === current.id && !active) {
              bad('不能停用当前登录账号')
            }
            await auth.setUserEnabled(id, active)
            reply.code(204).send()
          },
        )
      })
    },
    { prefix: '/api/v1/admin' },
  )
}
