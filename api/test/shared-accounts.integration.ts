import assert from 'node:assert/strict'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { createLedgerRows } from '@t-box/ledger-server/ledgers/create'
import { UserSessionEntity } from '@t-box/server-foundation/persistence/identity-entities'
import { createConnection } from 'mysql2/promise'
import { createVault, digest } from '../src/admin/crypto.js'
import { getConfig } from '../src/config.js'
import { createDataSource } from '../src/db/data-source.js'
import { initializeDatabase } from '../src/db/initialize.js'
import { databaseSchemas } from '../src/db/schema/index.js'
import { accountExtension, AccountTicket, CredentialAccount } from '../src/identity/account-entities.js'
import { appleAccountsExtension } from '../src/identity/apple-schema.js'
import { PhoneIdentity, PhoneRate } from '../src/identity/phone-entities.js'
import { PhoneLoginService } from '../src/identity/phone.js'
import { UserProfileEntity } from '../src/identity/profile-entity.js'
import { IdentityService } from '../src/identity/service.js'
import { WechatAccountConfiguration } from '../src/identity/wechat-configuration.js'
import { WechatIdentityEntity } from '../src/identity/wechat-entities.js'
import { WechatLoginService } from '../src/identity/wechat-login.js'
import { assertDisposableDatabase } from './fixtures.js'

const config = getConfig().mysql
assertDisposableDatabase(config.database)
const { database: _database, ...options } = config
const admin = await createConnection(options)
const database = 't_box_test_shared_' + randomUUID().replaceAll('-', '')
await admin.query(`CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`)
const source = await createDataSource({ ...config, database }).initialize()
try {
  // Install the previous schema, insert actual legacy users and business data, then run the real migration.
  await initializeDatabase(source, databaseSchemas.map((s) => ({ ...s, extensions: s.extensions?.filter((e) => e.id !== accountExtension.id && e.id !== appleAccountsExtension.id) })))
  const identity = new IdentityService(source, (db, userId) => createLedgerRows(db, userId, { name: '原有账本', template: 'daily' }))
  const key = randomBytes(32)
  const vault = createVault(key)
  const appId = 'wx1234567890abcdef'
  const a = await source.transaction((db) => identity.createExternal(db, '手机号独立昵称', 'phone'))
  const b = await source.transaction((db) => identity.createExternal(db, '微信独立昵称'))
  await source.getRepository(UserProfileEntity).insert([
    { userId: a.id, avatarUrl: 'https://example.com/a.png' },
    { userId: b.id, avatarUrl: 'https://example.com/b.png' },
  ])
  const p = '13900002001'
  const phoneHash = createHmac('sha256', key).update('phone-login:' + p).digest('hex')
  await source.getRepository(PhoneIdentity).insert({ phoneHash, userId: a.id, phoneCipher: vault.encrypt(p), masked: '139****2001' })
  await source.getRepository(WechatIdentityEntity).insert({ appId, openidHash: digest('openid_existing'), userId: b.id, openidCipher: vault.encrypt('openid_existing'), avatarUrl: 'https://example.com/old-wechat.png', updatedAt: new Date() })
  const snapshot = async () => {
    const data: Record<string, unknown> = {}
    for (const table of ['app_users', 'app_user_profiles', 'ledgers', 'ledger_members', 'bill_categories', 'phone_identities', 'wechat_identities']) {
      data[table] = await source.query(`SELECT * FROM ${table} ORDER BY 1,2`)
    }
    return data
  }
  const appleUser = await source.transaction((db) => identity.createExternal(db, 'Apple 原账号', 'apple'))
  const subject = digest('team:legacy')
  await source.createQueryBuilder().insert().into('apple_identities').values({ subject_hash: subject, user_id: appleUser.id }).execute()
  await source.createQueryBuilder().insert().into('apple_grants').values({ user_id: appleUser.id, client_id: 'web', token_cipher: 'original-cipher' }).execute()
  const before = await snapshot()
  const upgraded = await initializeDatabase(source, databaseSchemas)
  assert.equal(upgraded.upgraded, 2)
  assert.deepEqual(await snapshot(), before, 'real migration must not change existing user, profile, ledger, category or legacy binding rows')
  assert.equal((await initializeDatabase(source, databaseSchemas)).upgraded, 0, 'migration is restart-safe')
  assert.equal(await source.getRepository(CredentialAccount).count(), 3)
  const appleId = digest('apple::' + subject)
  assert.deepEqual((await identity.accounts.choice(source.manager, appleId)).accounts.map((user) => user.id), [appleUser.id])
  const migrated = await source.createQueryBuilder().select('g.token_cipher', 'cipher').from('apple_credential_grants', 'g').where({ credential_id: appleId }).getRawOne()
  assert.equal(migrated.cipher, 'original-cipher')
  const sms = { accessKeyId: 'test', accessKeySecret: 'test', signName: 'test', templateCode: 'SMS_123', codeParameter: 'code', dailyLimit: 1000 }
  const codes = new Map<string, string>()
  const phone = new PhoneLoginService(identity, key, () => sms, async (_config, number, code) => {
    codes.set(number, code)
  })
  const phoneProof = async (number: string, actor?: Awaited<ReturnType<typeof identity.authenticate>>) => {
    await source.getRepository(PhoneRate).clear()
    const challenge = await phone.send({ phone: number }, randomUUID(), actor)
    return phone.verify({ phone: number, id: challenge.id, code: codes.get(number) }, randomUUID(), 'test device', actor)
  }
  const wxConfig = new WechatAccountConfiguration(source, vault)
  await wxConfig.save({ enabled: true, appId, appSecret: 'fixtureSecret1234567890', frontendUrl: 'https://example.com', revision: 0 }, randomUUID())
  const wx = new WechatLoginService(wxConfig, identity, async (input) => {
    const url = new URL(String(input))
    return url.pathname.endsWith('access_token')
      ? Response.json({ openid: 'openid_' + url.searchParams.get('code'), access_token: 'fixture', scope: 'snsapi_userinfo' })
      : Response.json({ openid: url.searchParams.get('openid'), nickname: '不应覆盖原昵称', headimgurl: 'https://example.com/new.png' })
  })
  const begin = async (kind: 'login' | 'qr' | 'scan', actor?: Awaited<ReturnType<typeof identity.authenticate>>, parentId?: string) => {
    const secret = randomBytes(32).toString('hex')
    return { ...await wx.start({ kind, secret, ...(parentId ? { parentId } : {}) }, randomUUID(), 'test device', actor), secret }
  }
  const exchange = (flow: Awaited<ReturnType<typeof begin>>, code = 'existing') => wx.exchange({ id: flow.id, secret: flow.secret, state: flow.state, code })
  const legacyPhone = await phoneProof(p)
  assert.ok('token' in legacyPhone)
  assert.equal(legacyPhone.user.id, a.id)
  const legacyWx = await exchange(await begin('login'))
  assert.equal(legacyWx.session?.user.id, b.id)
  assert.equal(legacyWx.user?.nickname, b.nickname)
  assert.deepEqual(await snapshot(), before, 'legacy login preserves independent profiles and business data')
  const actorA = await identity.authenticate(legacyPhone.token)
  const actorB = await identity.authenticate(legacyWx.session!.token)
  const binding = await phoneProof(p, actorB)
  assert.ok('binding' in binding)
  assert.equal(binding.binding.accounts.length, 2)
  assert.equal((await identity.accounts.list(actorB)).accounts.length, 1, 'preview has no association side effects')
  await assert.rejects(identity.accounts.redeem({ ticket: binding.binding.ticket }, actorA), { code: 'ACCOUNT_CHOICE_INVALID' })
  await identity.accounts.redeem({ ticket: binding.binding.ticket }, actorB)
  await assert.rejects(identity.accounts.redeem({ ticket: binding.binding.ticket }, actorB), { code: 'ACCOUNT_CHOICE_INVALID' })
  assert.equal((await identity.accounts.list(actorA)).accounts.length, 2)
  assert.equal((await identity.accounts.list(actorB)).accounts.length, 2)
  assert.equal((await phone.status(actorA)).wechat, true)
  assert.equal((await phone.status(actorB)).phone, '139****2001')
  const countBeforeChoice = await source.getRepository(UserSessionEntity).count()
  const multiPhone = await phoneProof(p)
  assert.ok('selection' in multiPhone)
  assert.equal(multiPhone.selection.accounts.length, 2)
  assert.equal(await source.getRepository(UserSessionEntity).count(), countBeforeChoice, 'verification alone must not issue a multi-account business session')
  await assert.rejects(identity.accounts.redeem({ ticket: multiPhone.selection.ticket, userId: randomUUID() }), { code: 'ACCOUNT_CHOICE_INVALID' })
  const chosen = await identity.accounts.redeem({ ticket: multiPhone.selection.ticket, userId: b.id })
  assert.ok('token' in chosen)
  assert.equal(chosen.user.id, b.id)
  await assert.rejects(identity.accounts.redeem({ ticket: multiPhone.selection.ticket, userId: a.id }), { code: 'ACCOUNT_CHOICE_INVALID' })
  const remembered = await phoneProof(p)
  assert.ok('selection' in remembered)
  assert.equal(remembered.selection.selectedUserId, b.id, 'remember only preselection, never skip confirmation')
  const expired = await phoneProof(p)
  assert.ok('selection' in expired)
  await source.getRepository(AccountTicket).update({ tokenHash: digest(expired.selection.ticket) }, { expiresAt: new Date(0) })
  await assert.rejects(identity.accounts.redeem({ ticket: expired.selection.ticket, userId: b.id }), { code: 'ACCOUNT_CHOICE_INVALID' })

  const silentSecret = randomBytes(32).toString('hex')
  const silentFlow = { ...await wx.start({ kind: 'login', secret: silentSecret, silent: true }, randomUUID(), 'test device'), secret: silentSecret }
  const silentResult = await exchange(silentFlow)
  assert.equal(silentResult.session, undefined)
  assert.equal(silentResult.accountChoice?.accounts.length, 2, 'silent WeChat OAuth also requires account selection')
  assert.equal(silentResult.accountChoice?.selectedUserId, b.id, 'phone choice is remembered for the shared WeChat credential')
  await wx.confirm({ id: silentFlow.id, secret: silentFlow.secret, approve: false })
  const multiWxFlow = await begin('login')
  const multiWx = await exchange(multiWxFlow)
  assert.equal(multiWx.session, undefined)
  assert.equal(multiWx.accountChoice?.accounts.length, 2)
  await assert.rejects(wx.confirm({ id: multiWxFlow.id, secret: multiWxFlow.secret, approve: true }), { code: 'ACCOUNT_CHOICE_INVALID' })
  const wxChoice = await wx.confirm({ id: multiWxFlow.id, secret: multiWxFlow.secret, approve: true, userId: a.id })
  assert.equal(wxChoice.session?.user.id, a.id)
  const qr = await begin('qr')
  const scan = await begin('scan', undefined, qr.id)
  const scanResult = await exchange(scan)
  assert.equal(scanResult.accountChoice?.selectedUserId, a.id)
  assert.equal((await wx.poll({ id: qr.id, secret: qr.secret })).session, undefined)
  const approved = await wx.confirm({ id: scan.id, secret: scan.secret, approve: true, userId: b.id })
  const desktop = await wx.poll({ id: qr.id, secret: qr.secret })
  assert.equal(approved.session?.user.id, b.id)
  assert.equal(desktop.session?.user.id, b.id)
  assert.notEqual(desktop.session?.token, approved.session?.token)
  await assert.rejects(identity.accounts.switch({ userId: randomUUID() }, actorB, 'test'), { code: 'ACCOUNT_CHOICE_INVALID' })
  const switched = await identity.accounts.switch({ userId: a.id }, actorB, 'test')
  assert.equal(switched.user.id, a.id)
  await assert.rejects(identity.authenticate(legacyWx.session!.token), { code: 'UNAUTHENTICATED' })

  // Changing A's phone only removes A from P. Both users still share W until A changes W too.
  const rebind = await phoneProof('13900002002', actorA)
  assert.ok('binding' in rebind)
  await identity.accounts.redeem({ ticket: rebind.binding.ticket }, actorA)
  await assert.rejects(identity.accounts.redeem({ ticket: remembered.selection.ticket, userId: a.id }), { code: 'ACCOUNT_CHOICE_INVALID' })
  await assert.rejects(identity.authenticate(switched.token), { code: 'UNAUTHENTICATED' })
  const oldPhone = await phoneProof(p)
  assert.ok('token' in oldPhone)
  assert.equal(oldPhone.user.id, b.id)
  const newPhone = await phoneProof('13900002002')
  assert.ok('token' in newPhone)
  assert.equal(newPhone.user.id, a.id)
  assert.equal((await identity.accounts.list(actorA)).accounts.length, 2)
  const rebindWxFlow = await begin('login', actorA)
  const rebindWx = await exchange(rebindWxFlow, 'replacement')
  assert.equal(rebindWx.session, undefined)
  assert.equal((await identity.accounts.list(actorA)).accounts.length, 2, 'WeChat replacement waits for confirmation')
  await wx.confirm({ id: rebindWxFlow.id, secret: rebindWxFlow.secret, approve: true })
  assert.equal((await identity.accounts.list(actorA)).accounts.length, 1)
  const remainingWx = await exchange(await begin('login'))
  assert.equal(remainingWx.session?.user.id, b.id)
  const replacementWx = await exchange(await begin('login'), 'replacement')
  assert.equal(replacementWx.session?.user.id, a.id)
  await assert.rejects(identity.accounts.switch({ userId: b.id }, actorA, 'test'), { code: 'ACCOUNT_CHOICE_INVALID' })
  const aLinks = await phone.status(actorA)
  const aPhone = await source.getRepository(CredentialAccount).findOneByOrFail({ userId: a.id, kind: 'phone' })
  const staleBinding = await source.transaction(async (db) => {
    await identity.accounts.lock(db)
    return identity.accounts.binding(db, aPhone.credentialId, actorA)
  })
  const bLinksBefore = await source.getRepository(CredentialAccount).findBy({ userId: b.id })
  await assert.rejects(identity.accounts.unbind({ kind: 'wechat', version: 'stale' }, actorA), { code: 'ACCOUNT_BINDING_STALE' })
  await identity.accounts.unbind({ kind: 'wechat', version: aLinks.bindingVersion }, actorA)
  assert.equal((await phone.status(actorA)).wechat, false)
  assert.equal((await phone.status(actorA)).phone, aLinks.phone)
  await assert.rejects(identity.authenticate(replacementWx.session!.token), { code: 'UNAUTHENTICATED' })
  await assert.rejects(identity.accounts.redeem({ ticket: staleBinding.binding.ticket }, actorA), { code: 'ACCOUNT_CHOICE_INVALID' })
  assert.deepEqual(await source.getRepository(CredentialAccount).findBy({ userId: b.id }), bLinksBefore, 'unlink changes only the current account')
  await assert.rejects(identity.accounts.unbind({ kind: 'phone', version: (await phone.status(actorA)).bindingVersion }, actorA), { code: 'ACCOUNT_LOGIN_REQUIRED' })
  // Both requests use a valid session and the same observed bindings. Exactly one may win.
  const remainingActor = await identity.authenticate(remainingWx.session!.token)
  const bVersion = (await phone.status(remainingActor)).bindingVersion
  const removals = await Promise.allSettled(['phone', 'wechat'].map((kind) => identity.accounts.unbind({ kind, version: bVersion }, remainingActor)))
  assert.equal(removals.filter((result) => result.status === 'fulfilled').length, 1)
  const bAfter = await phone.status(remainingActor)
  assert.ok(!!bAfter.phone !== bAfter.wechat, 'a login method always survives concurrent unlink attempts')
  const lastKind = bAfter.phone ? 'phone' : 'wechat'
  await assert.rejects(identity.accounts.unbind({ kind: lastKind, version: bAfter.bindingVersion }, remainingActor), { code: 'ACCOUNT_LOGIN_REQUIRED' })
  assert.deepEqual(await snapshot(), before, 'binding, switching and unlinking preserve every original business/profile/legacy row')
  const signed = await source.transaction((db) => identity.accounts.login(db, appleId, 'test'))
  assert.ok('token' in signed)
  const appleActor = await identity.authenticate(signed.token)
  const appleWechat = await begin('login', appleActor)
  await exchange(appleWechat, 'apple-wechat')
  await wx.confirm({ id: appleWechat.id, secret: appleWechat.secret, approve: true })
  assert.equal((await exchange(await begin('login'), 'apple-wechat')).session?.user.id, appleUser.id)
  const added = await phoneProof('13900002007', appleActor)
  assert.ok('binding' in added)
  await identity.accounts.redeem({ ticket: added.binding.ticket }, appleActor)
  const signedPhone = await phoneProof('13900002007')
  assert.ok('token' in signedPhone)
  assert.equal(signedPhone.user.id, appleUser.id)
  assert.equal((await phone.status(appleActor)).apple, true)
  assert.deepEqual(await snapshot(), before)
  console.info('Shared-account migration, legacy logins, explicit selections, QR selection, preference, isolation, replay/expiry and rebind splitting passed')
} finally {
  await source.destroy()
  await admin.query(`DROP DATABASE \`${database}\``)
  await admin.end()
}
