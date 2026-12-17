import type { ApplePlatform } from '../src/identity/apple-provider.js'
import assert from 'node:assert/strict'
import { generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto'
import Fastify from 'fastify'
import { digest } from '../src/admin/crypto.js'
import { createDataSource } from '../src/db/data-source.js'
import { CredentialAccount } from '../src/identity/account-entities.js'
import { bindingVersion } from '../src/identity/accounts.js'
import { AppleProvider } from '../src/identity/apple-provider.js'
import { registerAppleLogin } from '../src/identity/apple-routes.js'
import { IdentityService } from '../src/identity/service.js'
import { assertDisposableDatabase } from './fixtures.js'

const source = createDataSource()
assertDisposableDatabase(String(source.options.database))
await source.initialize()
const app = Fastify()
const identity = new IdentityService(source, undefined, 'wechat', async () => {})
const apple = generateKeyPairSync('rsa', { modulusLength: 2048 })
const client = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
const config = { team: randomUUID(), kid: 'test', key: client.privateKey, bundle: 'cn.tboxos.ark', service: 'test.web', callback: 'https://api.example.com/api/v1/auth/apple/callback', origin: 'https://example.com' }
const encode = (data: unknown) => Buffer.from(JSON.stringify(data)).toString('base64url')
let nonce = ''
let calls = 0
const provider = new AppleProvider(config, async (url, init) => {
  if (String(url).endsWith('/keys')) {
    return Response.json({ keys: [{ ...apple.publicKey.export({ format: 'jwk' }), alg: 'RS256', use: 'sig', kid: 'a' }] })
  }
  const params = init!.body as URLSearchParams
  const [header, payload, signature] = params.get('client_secret')!.split('.')
  assert.ok(verify('sha256', Buffer.from(header + '.' + payload), { key: client.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature!, 'base64url')))
  calls++
  const code = params.get('code')
  const iat = Math.floor(Date.now() / 1000)
  const claims = {
    iss: 'https://appleid.apple.com',
    aud: params.get('client_id'),
    iat,
    exp: iat + 600,
    sub: ['other-apple', 'unclaimed', 'unrelated'].includes(code ?? '') ? code : 'user',
    nonce,
    ...(code === 'relay' ? { email: 'masked@privaterelay.appleid.com' } : {}),
    ...(code === 'expired' ? { exp: iat - 1 } : {}),
    ...(code === 'wrong-client' ? { aud: 'other' } : {}),
    ...(code === 'wrong-nonce' ? { nonce: 'other' } : {}),
  }
  const data = encode({ alg: 'RS256', kid: 'a' }) + '.' + encode(claims)
  const sig = sign('RSA-SHA256', Buffer.from(data), apple.privateKey).toString('base64url')
  return Response.json({ id_token: data + '.' + (code === 'bad-signature' ? 'fake' : sig), refresh_token: randomUUID() })
})
registerAppleLogin(app, identity, provider)
const post = (path: string, payload: object, token?: string) => app.inject({ method: 'POST', url: '/api/v1/auth/apple/' + path, payload, headers: token ? { authorization: 'Bearer ' + token } : {} })
const links = (userId: string) => source.getRepository(CredentialAccount).findBy({ userId })
async function binding(token: string, otherToken: string, code = 'no-profile') {
  const platform = 'web'
  const { data } = (await post('bind/start', { platform }, token)).json()
  nonce = data.nonce
  const body = { platform, code, proof: data.proof, state: data.state }
  assert.notEqual((await post('exchange', body)).statusCode, 200)
  assert.notEqual((await post('bind/exchange', body, otherToken)).statusCode, 200)
  const preview = await post('bind/exchange', body, token)
  assert.equal(preview.statusCode, 200, preview.body)
  assert.notEqual((await post('bind/exchange', body, token)).statusCode, 200)
  return preview.json().data.binding
}
async function login(platform: ApplePlatform, code: string) {
  const { data } = (await post('start', { platform })).json()
  nonce = data.nonce
  if (platform !== 'ios') {
    const url = new URL(data.url)
    assert.equal(url.searchParams.get('scope'), null)
    assert.equal(url.searchParams.get('nonce'), nonce)
    const response = await app.inject({ method: 'POST', url: '/api/v1/auth/apple/callback', headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams({ code, state: data.state }).toString() })
    if (platform === 'mac') {
      assert.ok(response.headers.location?.startsWith('arkapple://login?'))
    } else {
      assert.ok(response.headers.location?.startsWith(config.origin + '/apple-login.html#'))
      assert.ok(!response.headers.location?.includes(data.proof))
    }
  }
  const body = { platform, code, proof: data.proof, state: data.state }
  const before = calls
  assert.notEqual((await post('exchange', { ...body, state: 'fake' })).statusCode, 200)
  const result = await post('exchange', body)
  assert.notEqual((await post('exchange', body)).statusCode, 200)
  assert.equal(calls, before + 1)
  return result
}
try {
  for (const code of ['expired', 'wrong-client', 'wrong-nonce', 'bad-signature']) {
    assert.notEqual((await login('ios', code)).statusCode, 200)
  }
  const result = await login('ios', 'relay')
  assert.equal(result.statusCode, 200, result.body)
  assert.ok(!result.body.includes('privaterelay'))
  const actor = await identity.authenticate(result.json().data.token)
  for (const platform of ['web', 'mac', 'ios'] as const) {
    const again = await login(platform, 'no-profile')
    assert.equal(again.json().data.user.id, actor.user.id)
  }
  const original = result.json().data.token
  const other = await source.transaction(async (db) => {
    const user = await identity.createExternal(db, '原手机号账号', 'phone')
    const credential = await identity.accounts.credential(db, { kind: 'phone', scope: '', identifierHash: digest(randomUUID()), cipher: '', label: '139****1234' })
    await identity.accounts.attach(db, credential, user.id)
    return identity.session(db, user, 'phone')
  })
  const phoneActor = await identity.authenticate(other.token)
  const unbind = async (kind: string, who = phoneActor) => identity.accounts.unbind({ kind, version: bindingVersion(await links(who.user.id)) }, who)
  await assert.rejects(unbind('apple', actor), { code: 'ACCOUNT_LOGIN_REQUIRED' })
  assert.notEqual((await post('bind/start', { platform: 'web' })).statusCode, 200)
  const stale = await binding(other.token, original, 'unclaimed')
  assert.equal((await login('web', 'unclaimed')).statusCode, 200)
  assert.notEqual((await post('bind/confirm', { ticket: stale.ticket }, other.token)).statusCode, 200)
  const preview = await binding(other.token, original)
  assert.equal((await login('web', 'unrelated')).statusCode, 200)
  assert.equal(preview.accounts.length, 2)
  assert.equal((await links(other.user.id)).length, 1, 'preview is not confirmation')
  const confirm = { ticket: preview.ticket }
  assert.notEqual((await post('bind/confirm', confirm, original)).statusCode, 200)
  await assert.rejects(identity.accounts.redeem(confirm, phoneActor), { code: 'ACCOUNT_CHOICE_INVALID' })
  assert.equal((await post('bind/confirm', confirm, other.token)).statusCode, 200)
  assert.notEqual((await post('bind/confirm', confirm, other.token)).statusCode, 200)
  assert.deepEqual((await links(actor.user.id)).map((row) => row.kind), ['apple'], 'no implicit phone sharing')
  const multi = (await login('mac', 'no-profile')).json().data
  assert.equal(multi.token, undefined)
  assert.equal(multi.selection.accounts.length, 2)
  const select = { ticket: multi.selection.ticket, userId: other.user.id }
  assert.notEqual((await post('select', { ...select, userId: randomUUID() })).statusCode, 200)
  const selected = (await post('select', select)).json().data
  assert.equal(selected.user.id, other.user.id)
  assert.equal(selected.user.nickname, '原手机号账号')
  assert.notEqual((await post('select', select)).statusCode, 200)
  const remembered = (await login('ios', 'no-profile')).json().data.selection
  assert.equal(remembered.selectedUserId, other.user.id)
  const change = await binding(other.token, original, 'other-apple')
  assert.equal((await post('bind/confirm', { ticket: change.ticket }, other.token)).statusCode, 200)
  await assert.rejects(identity.authenticate(selected.token))
  assert.notEqual((await post('select', { ...select, ticket: remembered.ticket })).statusCode, 200)
  assert.equal((await login('ios', 'other-apple')).json().data.user.id, other.user.id)
  assert.equal((await login('web', 'no-profile')).json().data.user.id, actor.user.id)
  await assert.rejects(identity.accounts.unbind({ kind: 'phone', version: bindingVersion(await links(phoneActor.user.id)) }, phoneActor, { apple: false, phone: true }), { code: 'ACCOUNT_LOGIN_REQUIRED' })
  await unbind('apple')
  await assert.rejects(unbind('phone'), { code: 'ACCOUNT_LOGIN_REQUIRED' })
  const again = await binding(other.token, original)
  assert.equal((await post('bind/confirm', { ticket: again.ticket }, other.token)).statusCode, 200)
  const shared = (await login('ios', 'relay')).json().data.selection
  const appleSession = (await post('select', { ticket: shared.ticket, userId: actor.user.id })).json().data
  const switched = await identity.accounts.switch({ userId: other.user.id }, await identity.authenticate(appleSession.token), 'web')
  assert.equal(switched.user.id, other.user.id)
  await assert.rejects(identity.authenticate(appleSession.token))
  await unbind('apple')
  const appleId = (await links(actor.user.id))[0]!.credentialId
  const pending = async () => source.createQueryBuilder().select('g.client_id').from('apple_credential_grants', 'g').where({ credential_id: appleId }).andWhere('revoke_after IS NOT NULL').getRawMany()
  assert.equal((await pending()).length, 0, 'Apple access is still needed by the other account')
  const { ticket } = await identity.deactivation.prepare(actor)
  await identity.deactivation.confirm({ ticket, userId: actor.user.id, confirmation: '永久停用' }, actor)
  await assert.rejects(identity.authenticate(result.json().data.token))
  assert.equal((await pending()).length, 2)
  assert.notEqual((await login('ios', 'no-profile')).json().data.user.id, actor.user.id)
  console.log('Apple login integration passed')
} finally {
  await app.close()
  await source.destroy()
}
