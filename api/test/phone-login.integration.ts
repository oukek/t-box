import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { AppUserEntity, UserSessionEntity } from '@t-box/server-foundation/persistence/identity-entities'
import Fastify from 'fastify'
import { In } from 'typeorm'
import { createVault } from '../src/admin/crypto.js'
import { createDataSource } from '../src/db/data-source.js'
import { AccountPreference, AccountTicket, CredentialAccount, LoginCredential, WechatAccountFlow } from '../src/identity/account-entities.js'
import { PhoneConfiguration, PhoneSettings } from '../src/identity/phone-configuration.js'
import { PhoneChallenge, PhoneIdentity, PhoneRate, WechatBinding } from '../src/identity/phone-entities.js'
import { registerPhoneLogin } from '../src/identity/phone-routes.js'
import { PhoneLoginService } from '../src/identity/phone.js'
import { IdentityService } from '../src/identity/service.js'
import { WechatAccountConfiguration } from '../src/identity/wechat-configuration.js'
import { WechatAccountEntity, WechatFlowEntity, WechatIdentityEntity } from '../src/identity/wechat-entities.js'
import { WechatLoginService } from '../src/identity/wechat-login.js'
import { assertDisposableDatabase, cleanupUsers } from './fixtures.js'

const source = await createDataSource().initialize()
assertDisposableDatabase(source.options.database)
const key = randomBytes(32)
const identity = new IdentityService(source, undefined, 'wechat')
const codes = new Map<string, string>()
const config = { accessKeyId: 'test', accessKeySecret: 'test', signName: 'test', templateCode: 'SMS_123', codeParameter: 'code', dailyLimit: 1000 }
let sent = 0
let failSend = false
const phone = new PhoneLoginService(identity, key, () => config, async (_config, number, code) => {
  sent++
  codes.set(number, code)
  if (failSend) {
    throw new Error('provider failed')
  }
})
const http = Fastify()
registerPhoneLogin(http, { identity, phoneLogin: phone })
const users = new Set<string>()
const flows: string[] = []
let suffix = 1000
const number = () => '1390000' + String(++suffix)
const payload = (number: string, id: string) => ({ phone: number, id, code: codes.get(number)! })
async function login(number: string) {
  const challenge = await phone.send({ phone: number }, randomUUID())
  const result = await phone.verify(payload(number, challenge.id), randomUUID(), 'iPhone')
  assert.ok('token' in result)
  users.add(result.user.id)
  return result
}
const vault = createVault(key)
const smsSettings = new PhoneConfiguration(source, vault)
const oldSms = await source.getRepository(PhoneSettings).createQueryBuilder('settings').addSelect('settings.configCipher').where('settings.id=1').getOne()
const wxConfig = new WechatAccountConfiguration(source, vault)
const oldConfig = await source.getRepository(WechatAccountEntity).createQueryBuilder('account').addSelect('account.appSecretCipher').where('account.id=1').getOne()
const wx = new WechatLoginService(wxConfig, identity, async (input) => {
  const url = new URL(String(input))
  return url.pathname.endsWith('access_token')
    ? Response.json({ openid: 'openid_' + url.searchParams.get('code'), access_token: 'fixture', scope: 'snsapi_userinfo' })
    : Response.json({ openid: url.searchParams.get('openid'), nickname: '微信用户', headimgurl: '' })
})
async function begin(kind: 'login' | 'qr' | 'scan', actor?: Awaited<ReturnType<typeof identity.authenticate>>, parentId?: string) {
  const secret = randomBytes(32).toString('hex')
  const flow = await wx.start({ kind, secret, ...(parentId ? { parentId, silent: true } : {}) }, randomUUID(), 'fixture', actor)
  flows.push(flow.id)
  return { ...flow, secret }
}
const exchange = (flow: Awaited<ReturnType<typeof begin>>, code: string) => wx.exchange({ id: flow.id, secret: flow.secret, state: flow.state, code })
try {
  await source.getRepository(PhoneSettings).delete({ id: 1 })
  assert.equal((await smsSettings.view()).enabled, false)
  assert.equal(await smsSettings.runtime(), undefined)
  const stored = await smsSettings.save({ ...config, enabled: true, revision: 0 }, randomUUID())
  assert.equal('accessKeySecret' in stored, false)
  assert.equal(stored.hasAccessKeySecret, true)
  const encrypted = await source.getRepository(PhoneSettings).createQueryBuilder('s').addSelect('s.configCipher').getOneOrFail()
  assert.equal(encrypted.configCipher.includes('SMS_123'), false)
  assert.equal((await smsSettings.runtime())?.accessKeySecret, config.accessKeySecret)
  await assert.rejects(smsSettings.save({ ...stored, revision: 0 }, randomUUID()), { code: 'SMS_CONFIG_STALE' })
  await assert.rejects(smsSettings.save({ ...stored, accessKeyId: 'changed' }, randomUUID()), { code: 'SMS_CONFIG_INVALID' })
  const preserved = await smsSettings.save({ ...stored, accessKeySecret: '' }, randomUUID())
  assert.equal((await smsSettings.runtime())?.accessKeySecret, config.accessKeySecret)
  const gatedPhone = new PhoneLoginService(identity, key, () => smsSettings.runtime(), async (_config, number, code) => {
    codes.set(number, code)
  })
  const gatedNumber = number()
  const issued = await gatedPhone.send({ phone: gatedNumber }, randomUUID())
  await smsSettings.save({ ...preserved, enabled: false }, randomUUID())
  assert.equal(await gatedPhone.enabled(), false)
  await assert.rejects(gatedPhone.send({ phone: number() }, randomUUID()), { code: 'SMS_DISABLED' })
  await assert.rejects(gatedPhone.verify(payload(gatedNumber, issued.id), randomUUID(), ''), { code: 'SMS_DISABLED' })
  await wxConfig.save({ enabled: true, appId: 'wx1234567890abcdef', appSecret: 'fixtureSecret1234567890', frontendUrl: 'https://example.com', revision: oldConfig?.revision ?? 0 }, randomUUID())
  assert.equal((await http.inject({ url: '/api/v1/auth/phone/status' })).statusCode, 401)
  assert.equal((await http.inject({ method: 'POST', url: '/api/v1/auth/phone/bind/send', payload: { phone: number() } })).statusCode, 401)
  const configurationReply = await http.inject({ url: '/api/v1/auth/phone/configuration' })
  assert.deepEqual(configurationReply.json(), { data: { enabled: true } })
  assert.equal(configurationReply.headers['cache-control'], 'no-store')
  const aNumber = number()
  const a = await login(aNumber)
  const actorA = await identity.authenticate(a.token)
  assert.equal(actorA.user.id, a.user.id, 'phone-only users authenticate in production identity mode')
  assert.equal((await phone.status(actorA)).phone, aNumber.slice(0, 3) + '****' + aNumber.slice(-4))
  const attemptsBefore = sent
  await assert.rejects(phone.send({ phone: aNumber }, randomUUID()), { code: 'RATE_LIMIT' })
  assert.equal(sent, attemptsBefore)

  const badNumber = number()
  const bad = await phone.send({ phone: badNumber }, randomUUID())
  const wrong = codes.get(badNumber) === '000000' ? '000001' : '000000'
  for (let i = 0; i < 5; i++) {
    await assert.rejects(phone.verify({ ...payload(badNumber, bad.id), code: wrong }, randomUUID(), ''), { code: 'PHONE_CODE_INVALID' })
  }
  await assert.rejects(phone.verify(payload(badNumber, bad.id), randomUUID(), ''), { code: 'PHONE_CODE_INVALID' })
  assert.equal((await source.getRepository(PhoneChallenge).findOneByOrFail({ id: bad.id })).attempts, 5)

  const singleNumber = number()
  const single = await phone.send({ phone: singleNumber }, randomUUID())
  const outcomes = await Promise.allSettled([1, 2].map(() => phone.verify(payload(singleNumber, single.id), randomUUID(), 'web')))
  assert.equal(outcomes.filter((r) => r.status === 'fulfilled').length, 1)
  for (const r of outcomes) {
    if (r.status === 'fulfilled' && 'user' in r.value) {
      users.add(r.value.user.id)
    }
  }
  const expiredNumber = number()
  const expired = await phone.send({ phone: expiredNumber }, randomUUID())
  await source.getRepository(PhoneChallenge).update({ id: expired.id }, { expiresAt: new Date(0) })
  await assert.rejects(phone.verify(payload(expiredNumber, expired.id), randomUUID(), ''), { code: 'PHONE_CODE_INVALID' })

  const wxFlow = await begin('login')
  const wxSession = (await exchange(wxFlow, 'existing')).session!
  users.add(wxSession.user.id)
  const wxActor = await identity.authenticate(wxSession.token)
  const bindingNumber = number()
  const binding = await phone.send({ phone: bindingNumber }, randomUUID(), wxActor)
  await assert.rejects(phone.verify(payload(bindingNumber, binding.id), randomUUID(), ''), { code: 'PHONE_CODE_INVALID' })
  await assert.rejects(phone.verify(payload(bindingNumber, binding.id), randomUUID(), '', actorA), { code: 'PHONE_CODE_INVALID' })
  const proposal = await phone.verify(payload(bindingNumber, binding.id), randomUUID(), '', wxActor)
  assert.ok('binding' in proposal)
  assert.equal((await phone.status(wxActor)).phone, null)
  assert.deepEqual(await identity.accounts.redeem({ ticket: proposal.binding.ticket }, wxActor), { bound: true })
  assert.ok((await phone.status(wxActor)).phone)

  const httpLoginNumber = number()
  const sentReply = await http.inject({ method: 'POST', url: '/api/v1/auth/phone/send', payload: { phone: httpLoginNumber } })
  assert.equal(sentReply.statusCode, 200)
  assert.ok(!sentReply.body.includes(codes.get(httpLoginNumber)!))
  const loginReply = await http.inject({ method: 'POST', url: '/api/v1/auth/phone/login', payload: payload(httpLoginNumber, sentReply.json().data.id) })
  assert.equal(loginReply.statusCode, 200)
  users.add(loginReply.json().data.user.id)

  // Existing phone account cannot be taken over by binding from another logged-in account.
  await source.getRepository(PhoneRate).clear()
  const collision = await phone.send({ phone: aNumber }, randomUUID(), wxActor)
  const collisionPreview = await phone.verify(payload(aNumber, collision.id), randomUUID(), '', wxActor)
  assert.ok('binding' in collisionPreview)
  assert.equal(collisionPreview.binding.accounts.length, 2)
  assert.equal((await phone.status(wxActor)).phone, bindingNumber.slice(0, 3) + '****' + bindingNumber.slice(-4), 'preview does not change bindings')
  const wxPhoneLogin = await login(bindingNumber)
  assert.equal(wxPhoneLogin.user.id, wxSession.user.id)

  // QR binding does not persist on scan or cancellation.
  const qr = await begin('qr', actorA)
  const scan = await begin('scan', undefined, qr.id)
  assert.equal(scan.binding, true)
  assert.ok(scan.authorizationUrl?.includes('snsapi_userinfo'))
  const scanned = await exchange(scan, 'newphone')
  assert.equal(scanned.binding, true)
  assert.equal(scanned.session, undefined)
  assert.equal(await source.getRepository(CredentialAccount).existsBy({ userId: a.user.id, kind: 'wechat' }), false)
  await wx.confirm({ id: scan.id, secret: scan.secret, approve: false })
  assert.equal(await source.getRepository(CredentialAccount).existsBy({ userId: a.user.id, kind: 'wechat' }), false)

  const nextQr = await begin('qr', actorA)
  const nextScan = await begin('scan', undefined, nextQr.id)
  await exchange(nextScan, 'newphone')
  await wx.confirm({ id: nextScan.id, secret: nextScan.secret, approve: true })
  assert.equal((await phone.status(actorA)).wechat, true)
  const existingLogin = await begin('login')
  assert.equal((await exchange(existingLogin, 'newphone')).session?.user.id, a.user.id)

  const conflict = await begin('login', actorA)
  const conflictPreview = await exchange(conflict, 'existing')
  assert.equal(conflictPreview.session, undefined)
  assert.equal(conflictPreview.accountChoice?.accounts.length, 2)
  await wx.confirm({ id: conflict.id, secret: conflict.secret, approve: false })
  assert.equal((await identity.authenticate(wxSession.token)).user.id, wxSession.user.id)
  const b = await login(number())
  const actorB = await identity.authenticate(b.token)
  const revoked = await begin('login', actorB)
  await identity.logout(actorB)
  await assert.rejects(exchange(revoked, 'revoked'), { code: 'UNAUTHENTICATED' })

  failSend = true
  const failedNumber = number()
  await assert.rejects(phone.send({ phone: failedNumber }, randomUUID()))
  const failed = await source.getRepository(PhoneChallenge).findOneByOrFail({ sent: false })
  await assert.rejects(phone.verify(payload(failedNumber, failed.id), randomUUID(), ''), { code: 'PHONE_CODE_INVALID' })
  console.info('Phone login, replay/expiry/attempt limits, binding, WeChat confirmation and conflicts passed')
} finally {
  await source.getRepository(AccountTicket).clear()
  await source.getRepository(AccountPreference).clear()
  await source.getRepository(WechatAccountFlow).clear()
  await source.getRepository(CredentialAccount).clear()
  await source.getRepository(LoginCredential).clear()
  // This suite owns this explicitly disposable schema's SMS fixtures.
  await source.getRepository(PhoneChallenge).clear()
  await source.getRepository(PhoneRate).clear()
  if (flows.length) {
    await source.getRepository(WechatBinding).delete({ flowId: In(flows) })
    await source.getRepository(WechatFlowEntity).delete({ id: In(flows) })
  }
  if (users.size) {
    await source.getRepository(PhoneIdentity).delete({ userId: In([...users]) })
    await source.getRepository(UserSessionEntity).delete({ userId: In([...users]) })
    await source.getRepository(WechatIdentityEntity).delete({ userId: In([...users]) })
    await cleanupUsers(source, [...users])
    await source.getRepository(AppUserEntity).delete({ id: In([...users]) })
  }
  if (oldConfig) {
    await source.getRepository(WechatAccountEntity).save(oldConfig)
  } else {
    await source.getRepository(WechatAccountEntity).delete({ id: 1 })
  }
  if (oldSms) {
    await source.getRepository(PhoneSettings).save(oldSms)
  } else {
    await source.getRepository(PhoneSettings).delete({ id: 1 })
  }
  await http.close()
  await source.destroy()
}
