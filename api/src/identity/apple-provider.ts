import type { JsonWebKey } from 'node:crypto'
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { ErrorCode } from '../error-codes.js'

const issuer = 'https://appleid.apple.com'
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
const now = () => Math.floor(Date.now() / 1000)
type AppleKey = JsonWebKey & { kid: string }
export type ApplePlatform = 'ios' | 'mac' | 'web'

export function appleConfiguration(env = process.env) {
  const { APPLE_TEAM_ID: team, APPLE_KEY_ID: kid, APPLE_KEY_PATH: file, APPLE_SERVICE_ID: service, APPLE_CALLBACK_URL: callback, APPLE_WEB_ORIGIN: origin } = env
  if (!team || !kid || !file) {
    return
  }
  const key = createPrivateKey(readFileSync(file))
  if (key.asymmetricKeyDetails?.namedCurve !== 'prime256v1' ||
    (callback && (!callback.startsWith('https://') || new URL(callback).pathname !== '/api/v1/auth/apple/callback')) ||
    (origin && (!origin.startsWith('https://') || new URL(origin).origin !== origin))) {
    throw ErrorCode.APPLE_LOGIN_DISABLED()
  }
  return { team, kid, key, service, callback, origin, bundle: 'cn.tboxos.ark' }
}

export class AppleProvider {
  private keys: AppleKey[] = []
  private expires = 0
  private loading?: Promise<void>
  constructor(readonly config: NonNullable<ReturnType<typeof appleConfiguration>>, private http = fetch) {}

  client(platform: ApplePlatform) {
    const { service, callback, origin, bundle } = this.config
    return platform === 'ios' ? bundle : callback && (platform === 'mac' || origin) ? service : undefined
  }

  authorize(platform: ApplePlatform, state: string, nonce: string) {
    const client = this.client(platform)
    if (!client) {
      throw ErrorCode.APPLE_LOGIN_DISABLED()
    }
    if (platform !== 'ios') {
      const params = new URLSearchParams({ client_id: client, redirect_uri: this.config.callback!, response_type: 'code', response_mode: 'form_post', state, nonce })
      return issuer + '/auth/authorize?' + params
    }
  }

  private async post(path: 'token' | 'revoke', client: string, params: Record<string, string>) {
    const { team, kid, key } = this.config
    const iat = now()
    const data = encode({ alg: 'ES256', kid }) + '.' + encode({ iss: team, iat, exp: iat + 300, aud: issuer, sub: client })
    const signature = sign('sha256', Buffer.from(data), { key, dsaEncoding: 'ieee-p1363' })
    const body = new URLSearchParams({ client_id: client, client_secret: data + '.' + signature.toString('base64url'), ...params })
    const response = await this.http(issuer + '/auth/' + path, { method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(8000) })
    if (!response.ok) {
      throw ErrorCode.APPLE_LOGIN_FAILED()
    }
    return response
  }

  async revoke(client: string, token: string) {
    await this.post('revoke', client, { token, token_type_hint: 'refresh_token' })
  }

  private async refreshKeys() {
    const response = await this.http(issuer + '/auth/keys', { signal: AbortSignal.timeout(5000), redirect: 'error' })
    if (!response.ok) {
      throw ErrorCode.APPLE_LOGIN_FAILED()
    }
    this.keys = (await response.json() as { keys: AppleKey[] }).keys
    this.expires = now() + 3600
  }

  async exchange(platform: ApplePlatform, code: string, nonce: string) {
    const client = this.client(platform)
    if (!client) {
      throw ErrorCode.APPLE_LOGIN_DISABLED()
    }
    const response = await this.post('token', client, {
      code,
      grant_type: 'authorization_code',
      ...(platform !== 'ios' ? { redirect_uri: this.config.callback! } : {}),
    })
    const { id_token: token, refresh_token: refresh } = await response.json() as { id_token: string, refresh_token: string }
    const parts = token.split('.')
    if (parts.length !== 3 || !refresh) {
      throw ErrorCode.APPLE_LOGIN_FAILED()
    }
    const [header, body, signature] = parts as [string, string, string]
    const { alg, kid } = JSON.parse(Buffer.from(header, 'base64url').toString())
    if (this.expires <= now() || !this.keys.some((k) => k.kid === kid)) {
      this.loading ??= this.refreshKeys().finally(() => {
        this.loading = undefined
      })
      await this.loading
    }
    const jwk = this.keys.find((k) => k.kid === kid && k.kty === 'RSA' && k.use === 'sig' && k.alg === 'RS256')
    if (alg !== 'RS256' || !jwk || !verify('RSA-SHA256', Buffer.from(header + '.' + body), createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(signature, 'base64url'))) {
      throw ErrorCode.APPLE_LOGIN_FAILED()
    }
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString())
    if (claims.iss !== issuer || claims.aud !== client || claims.nonce !== nonce ||
      !Number.isSafeInteger(claims.exp) || claims.exp <= now() || !Number.isSafeInteger(claims.iat) || claims.iat > now() + 60 ||
      typeof claims.sub !== 'string' || !claims.sub) {
      throw ErrorCode.APPLE_LOGIN_FAILED()
    }
    return { subject: claims.sub as string, refresh, client }
  }
}
