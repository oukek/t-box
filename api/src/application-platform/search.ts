import type { ApplicationSearchResult, AppPlatform, SearchResultBinding } from '@t-box/app-contracts'
import type { ApplicationSearchProvider } from '@t-box/app-server-sdk'
import type { FastifyInstance } from 'fastify'
import type { Actor } from '../application-sdk/contracts.js'
import type { ApplicationPlatform } from './service.js'
import { applicationSearchLimit, applicationSearchQueryLimit, validId } from '@t-box/app-contracts'
import { ErrorCode } from '../error-codes.js'

function validResultId(value: unknown): value is string {
  return typeof value === 'string' && /^[\w.-]{1,100}$/.test(value)
}

export class ApplicationSearch {
  private readonly providers = new Map<string, ApplicationSearchProvider>()

  constructor(private readonly platform: Pick<ApplicationPlatform, 'assertActive' | 'subject'>) {}

  register(provider: ApplicationSearchProvider) {
    if (!validId(provider.appId) || !provider.permission || this.providers.has(provider.appId)) {
      throw ErrorCode.INTERNAL_DUPLICATE_BACKEND_BINDING()
    }
    this.providers.set(provider.appId, provider)
  }

  private async authorization(userId: string, provider: ApplicationSearchProvider, platform: AppPlatform, expected?: SearchResultBinding) {
    const { release, installation } = await this.platform.assertActive(userId, provider.appId, expected)
    if (!release.platforms.includes(platform) || !release.permissions.includes(provider.permission) || !installation.grants.includes(provider.permission)) {
      throw ErrorCode.APP_PERMISSION_DENIED()
    }
    return { releaseId: release.releaseId, generation: installation.generation }
  }

  async find(userId: string, query: string, platform: AppPlatform, signal: AbortSignal, target?: string) {
    const providers = [...this.providers.values()].filter((provider) => target === undefined || provider.appId === target)
    const groups = await Promise.all(providers.map(async (provider) => {
      const { appId } = provider
      const accountScope = this.platform.subject(userId, appId)
      try {
        const authorization = await this.authorization(userId, provider, platform)
        signal.throwIfAborted()
        const items = await provider.find(query, applicationSearchLimit, { userId, subject: accountScope, signal, ...authorization })
        const current = await this.authorization(userId, provider, platform)
        if (signal.aborted || current.releaseId !== authorization.releaseId || current.generation !== authorization.generation) {
          return { results: [], partial: false }
        }
        const seen = new Set<string>()
        const results: ApplicationSearchResult[] = []
        for (const item of items.slice(0, applicationSearchLimit)) {
          if (validResultId(item.id) && typeof item.title === 'string' && item.title.trim() && !seen.has(item.id)) {
            seen.add(item.id)
            results.push({
              id: item.id,
              title: item.title.trim().slice(0, 200),
              ...(typeof item.detail === 'string' && item.detail.trim() && { detail: item.detail.trim().slice(0, 220) }),
              appId,
              accountScope,
              ...authorization,
            })
          }
        }
        return { results, partial: false }
      } catch (cause) {
        const code = (cause as { code?: string } | null)?.code
        const unavailable = ['APP_NOT_INSTALLED', 'APP_RUNTIME_EXPIRED', 'APP_PERMISSION_REVOKED', 'APP_PERMISSION_DENIED'].includes(code ?? '')
        return { results: [], partial: !signal.aborted && !unavailable }
      }
    }))
    return { results: groups.flatMap((group) => group.results), partial: groups.some((group) => group.partial) }
  }

  async resolve(userId: string, result: SearchResultBinding, platform: AppPlatform, signal: AbortSignal) {
    const provider = this.providers.get(result.appId)
    if (!provider || result.accountScope !== this.platform.subject(userId, result.appId)) {
      throw ErrorCode.APP_PERMISSION_DENIED('此搜索结果已失效，请重新搜索')
    }
    const binding = await this.authorization(userId, provider, platform, result)
    signal.throwIfAborted()
    const params = await provider.resolve(result.id, { userId, subject: result.accountScope, signal, ...binding })
    await this.authorization(userId, provider, platform, result)
    signal.throwIfAborted()
    if (!params) {
      throw ErrorCode.APP_PERMISSION_DENIED('内容已不可用，请重新搜索')
    }
    return { appId: result.appId, params }
  }
}

function validPlatform(value: unknown): value is AppPlatform {
  return value === 'web' || value === 'ios' || value === 'android'
}

export function registerApplicationSearch(app: FastifyInstance, search: ApplicationSearch, actor: (authorization: string | undefined) => Promise<Actor>) {
  app.get<{ Querystring: { q?: string, platform?: string }, Params: { appId?: string } }>('/api/v1/host/search/:appId?', { config: { rateLimit: { max: 90, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { q, platform } = req.query
    const { appId } = req.params
    if (typeof q !== 'string' || !q.trim() || q.length > applicationSearchQueryLimit || !validPlatform(platform) || (appId !== undefined && !validId(appId))) {
      throw ErrorCode.INVALID_APP_INVOCATION('搜索参数无效')
    }
    const account = await actor(req.headers.authorization)
    reply.header('Cache-Control', 'no-store')
    return { data: await search.find(account.user.id, q.trim(), platform, req.signal, appId) }
  })
  app.post<{ Body: SearchResultBinding & { platform: AppPlatform } }>('/api/v1/host/search/open', { bodyLimit: 2048 }, async (req, reply) => {
    const value = req.body
    if (!value || !validId(value.appId) || !validResultId(value.id) || !validResultId(value.releaseId) || !Number.isSafeInteger(value.generation) || value.generation < 1 || !/^[0-9a-f]{64}$/.test(value.accountScope) || !validPlatform(value.platform)) {
      throw ErrorCode.INVALID_APP_INVOCATION('搜索结果无效')
    }
    const account = await actor(req.headers.authorization)
    reply.header('Cache-Control', 'no-store')
    return { data: await search.resolve(account.user.id, value, value.platform, req.signal) }
  })
}
