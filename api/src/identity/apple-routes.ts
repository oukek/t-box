import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { ApplePlatform } from './apple-provider.js'
import type { IdentityService } from './service.js'
import { randomBytes } from 'node:crypto'
import { createVault, digest, loadEncryptionKey } from '../admin/crypto.js'
import { ErrorCode } from '../error-codes.js'
import { AccountTicket, CredentialAccount } from './account-entities.js'
import { retainAppleGrant } from './apple-grants.js'
import { appleConfiguration, AppleProvider } from './apple-provider.js'
import { deviceLabel } from './security.js'
import { bearer } from './service.js'
import { sessionDevice } from './session-policy.js'

function configuredProvider(app: FastifyInstance) {
  try {
    const config = appleConfiguration()
    return config && new AppleProvider(config)
  } catch {
    // A missing key mount must not take down SMS or WeChat authentication.
    app.log.error('APPLE_LOGIN_CONFIGURATION_INVALID')
    return undefined
  }
}

function channel(value: unknown): ApplePlatform {
  if (value !== 'ios' && value !== 'web' && value !== 'mac') {
    throw ErrorCode.INVALID_ARGUMENTS()
  }
  return value
}

export function registerAppleLogin(app: FastifyInstance, identity: IdentityService, provider = configuredProvider(app)) {
  const db = identity.source
  const vault = createVault(loadEncryptionKey())
  app.register(async (scope) => {
    scope.addHook('onRequest', async (_, reply) => {
      reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer')
    })
    scope.get('/configuration', async () => ({ data: {
      ios: !!provider?.client('ios'),
      web: !!provider?.client('web'),
      mac: !!provider?.client('mac'),
    } }))
    if (!provider) {
      return
    }
    const cleanup = async () => {
      await db.createQueryBuilder().delete().from('apple_login_challenges').where('expires_at <= UTC_TIMESTAMP(3)').execute()
      const pending = await db.createQueryBuilder().select(['credential_id', 'client_id', 'token_cipher']).from('apple_credential_grants', 'g').where('revoke_after <= UTC_TIMESTAMP(3)').limit(20).getRawMany()
      for (const grant of pending) {
        const key = { credential_id: grant.credential_id, client_id: grant.client_id, token_cipher: grant.token_cipher }
        try {
          // A later login may have renewed the grant since this batch was read.
          const due = await db.createQueryBuilder().select('1').from('apple_credential_grants', 'g').where(key).andWhere('revoke_after <= UTC_TIMESTAMP(3)').getRawOne()
          if (due) {
            await provider.revoke(grant.client_id, vault.decrypt(grant.token_cipher))
            await db.createQueryBuilder().delete().from('apple_credential_grants').where(key).andWhere('revoke_after <= UTC_TIMESTAMP(3)').execute()
          }
        } catch {
          scope.log.warn('APPLE_REVOCATION_PENDING')
        }
      }
      // Drain revocations queued before the shared-credential migration.
      const grants = await db.createQueryBuilder().select(['user_id', 'client_id', 'token_cipher']).from('apple_grants', 'g').where({ revoke_pending: 1 }).limit(20).getRawMany()
      for (const grant of grants) {
        try {
          await provider.revoke(grant.client_id, vault.decrypt(grant.token_cipher))
          await db.createQueryBuilder().delete().from('apple_grants').where({ user_id: grant.user_id, client_id: grant.client_id, revoke_pending: 1 }).execute()
        } catch {
          scope.log.warn('APPLE_REVOCATION_PENDING')
        }
      }
    }
    let cleaning: Promise<void> | undefined
    const retry = () => {
      cleaning ??= cleanup().catch(() => scope.log.warn('APPLE_CLEANUP_FAILED')).finally(() => {
        cleaning = undefined
      })
    }
    const timer = setInterval(retry, 60000)
    timer.unref()
    scope.addHook('onClose', async () => {
      clearInterval(timer)
      await cleaning
    })
    const principal = (req: FastifyRequest) => identity.authenticate(bearer(req.headers.authorization))
    const challengeKey = (platform: ApplePlatform, proof: string, session?: string) =>
      digest(session ? `bind:${session}:${platform}:${proof}` : `${platform}:${proof}`)
    scope.post('/select', async (req) => ({ data: await identity.accounts.redeem(req.body, undefined, 'apple') }))
    scope.post('/bind/confirm', async (req) => ({ data: await identity.accounts.redeem(req.body, await principal(req), 'apple') }))
    interface Start { platform: unknown }
    type Exchange = Start & { proof: string, code: string, state: string }
    const start = (binding: boolean) => async (req: FastifyRequest<{ Body: Start }>) => {
      const actor = binding ? await principal(req) : undefined
      identity.limit('apple:' + req.ip, 60)
      const platform = channel(req.body?.platform)
      const proof = randomBytes(32).toString('hex')
      const state = platform + '.' + digest('state:' + proof)
      const nonce = digest('nonce:' + proof)
      const url = provider.authorize(platform, state, nonce)
      await db.createQueryBuilder().insert().into('apple_login_challenges').values({ proof_hash: challengeKey(platform, proof, actor?.sessionHash), expires_at: () => 'DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 5 MINUTE)' }).execute()
      return { data: { proof, state, nonce, url } }
    }
    scope.post<{ Body: Start }>('/start', start(false))
    scope.post<{ Body: Start }>('/bind/start', start(true))
    scope.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 16384 }, (_, raw, done) => done(null, Object.fromEntries(new URLSearchParams(String(raw)))))
    scope.post<{ Body: { code?: string, state?: string, error?: string } }>('/callback', async (req, reply) => {
      const { code, state, error } = req.body ?? {}
      if (typeof state !== 'string' || !/^(?:mac|web)\.[a-f0-9]{64}$/.test(state)) {
        throw ErrorCode.APPLE_LOGIN_FAILED()
      }
      // No bearer token or initiating proof is exposed to the browser callback.
      const params = new URLSearchParams({ state, code: typeof code === 'string' && code.length < 4096 && !error ? code : '', cancelled: String(error === 'user_cancelled_authorize') })
      if (state.startsWith('mac.')) {
        return reply.redirect('arkapple://login?' + params, 303)
      }
      if (!provider.config.origin) {
        throw ErrorCode.APPLE_LOGIN_DISABLED()
      }
      return reply.redirect(provider.config.origin + '/apple-login.html#' + params, 303)
    })
    const exchange = (binding: boolean) => async (req: FastifyRequest<{ Body: Exchange }>) => {
      const actor = binding ? await principal(req) : undefined
      const platform = channel(req.body?.platform)
      const { proof, state, code } = req.body
      if (typeof proof !== 'string' || !/^[a-f0-9]{64}$/.test(proof) || state !== platform + '.' + digest('state:' + proof) || typeof code !== 'string' || !code || code.length > 4096) {
        throw ErrorCode.APPLE_LOGIN_FAILED()
      }
      const consumed = await db.createQueryBuilder().delete().from('apple_login_challenges').where({ proof_hash: challengeKey(platform, proof, actor?.sessionHash) }).andWhere('expires_at > UTC_TIMESTAMP(3)').execute()
      if (!consumed.affected) {
        throw ErrorCode.APPLE_LOGIN_FAILED()
      }
      const grant = await provider.exchange(platform, code, digest('nonce:' + proof)).catch(() => {
        throw ErrorCode.APPLE_LOGIN_FAILED()
      })
      const subject = digest(provider.config.team + ':' + grant.subject)
      const device = sessionDevice(deviceLabel(req.headers['user-agent']), req.headers['x-tbox-client'])
      const data = await db.transaction(async (manager) => {
        await identity.accounts.lock(manager)
        if (actor) {
          await identity.authenticateHash(actor.sessionHash, manager)
        }
        const credential = await identity.accounts.credential(manager, { kind: 'apple', scope: '', identifierHash: subject, cipher: '', label: 'Apple' })
        const linked = await manager.getRepository(CredentialAccount).existsBy({ credentialId: credential.id })
        if (!actor && !linked) {
          const user = await identity.createExternal(manager, '方舟用户', 'apple')
          await identity.accounts.attach(manager, credential, user.id)
          await manager.getRepository(AccountTicket).delete({ credentialId: credential.id })
        }
        // Unconfirmed authorizations expire after the five-minute binding ticket.
        const provisional = actor && !linked
        await manager.createQueryBuilder().insert().into('apple_credential_grants').values({
          credential_id: credential.id,
          client_id: grant.client,
          token_cipher: vault.encrypt(grant.refresh),
          revoke_after: provisional ? () => 'DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 6 MINUTE)' : null,
        }).orUpdate(['token_cipher', 'revoke_after'], ['credential_id', 'client_id']).execute()
        if (!provisional) {
          await retainAppleGrant(manager, credential.id)
        }
        return actor
          ? identity.accounts.binding(manager, credential.id, actor)
          : identity.accounts.login(manager, credential.id, device)
      })
      return { data }
    }
    scope.post<{ Body: Exchange }>('/exchange', exchange(false))
    scope.post<{ Body: Exchange }>('/bind/exchange', exchange(true))
  }, { prefix: '/api/v1/auth/apple' })
  return (client: unknown) => !!provider?.client(client === 'ios' || client === 'mac' ? client : 'web')
}
