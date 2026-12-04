import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { AppUserEntity, UserSessionEntity } from '@t-box/server-foundation/persistence/identity-entities'
import { In } from 'typeorm'
import { createDataSource } from '../src/db/data-source.js'
import { CredentialAccount, LoginCredential } from '../src/identity/account-entities.js'
import { PhoneLoginService } from '../src/identity/phone.js'
import { ReviewAccount } from '../src/identity/review-accounts.js'
import { IdentityService } from '../src/identity/service.js'
import { assertDisposableDatabase, cleanupUsers } from './fixtures.js'

const source = await createDataSource().initialize()
assertDisposableDatabase(source.options.database)
const identity = new IdentityService(source)
let sends = 0
const phone = new PhoneLoginService(identity, randomBytes(32), () => undefined, async () => {
  sends++
})
const users: string[] = []
const creds: string[] = []
const admin = randomUUID()
const number = '13900003001'
try {
  const rows = await phone.reviews.create({ phone: number, code: '012345', nickname: '审核测试' }, admin)
  const review = rows.find((r) => r.phone === number)!
  users.push(review.userId)
  creds.push(...(await source.getRepository(CredentialAccount).findBy({ userId: review.userId })).map((l) => l.credentialId))
  assert.ok(!JSON.stringify(rows).includes('012345'))
  assert.equal(await phone.enabled(), false)
  assert.equal(await phone.loginAvailable(), true)
  const sent = await phone.send({ phone: number }, 'test-ip')
  assert.equal(sends, 0)
  assert.ok(!JSON.stringify(sent).includes('012345'))
  const login = await phone.verify({ phone: number, code: '012345' }, 'test-ip', 'iOS')
  assert.ok('token' in login)
  assert.equal(login.user.id, review.userId)
  const actor = await identity.authenticate(login.token)
  assert.equal((await phone.status(actor)).review, true)
  await assert.rejects(identity.accounts.unbind({ kind: 'phone', version: (await phone.status(actor)).bindingVersion }, actor), { code: 'REVIEW_ACCOUNT_ISOLATED' })
  await assert.rejects(phone.send({ phone: '13900003002' }, 'test-ip', actor), { code: 'REVIEW_ACCOUNT_ISOLATED' })
  await assert.rejects(identity.accounts.switch({ userId: review.userId }, actor, 'test'), { code: 'REVIEW_ACCOUNT_ISOLATED' })
  const outsider = await source.transaction(async (db) => {
    const user = await identity.createExternal(db, '真实用户', 'phone')
    users.push(user.id)
    const credential = await identity.accounts.credential(db, { kind: 'phone', scope: '', identifierHash: 'a'.repeat(64), cipher: 'unused', label: '139****3002' })
    creds.push(credential.id)
    await identity.accounts.attach(db, credential, user.id)
    return identity.session(db, user)
  })
  const outsiderActor = await identity.authenticate(outsider.token)
  await assert.rejects(phone.verify({ phone: number, code: '012345' }, 'test-ip', '', outsiderActor), { code: 'REVIEW_ACCOUNT_ISOLATED' })
  await assert.rejects(source.transaction((db) => identity.accounts.preview(db, creds[0]!, outsiderActor)), { code: 'REVIEW_ACCOUNT_ISOLATED' })
  await assert.rejects(phone.reviews.create({ phone: number, code: '654321', nickname: '重复' }, admin), { code: 'REVIEW_ACCOUNT_INVALID' })
  for (let i = 0; i < 5; i++) {
    await assert.rejects(phone.verify({ phone: number, code: '999999' }, randomUUID(), ''), { code: 'PHONE_CODE_INVALID' })
  }
  await assert.rejects(phone.verify({ phone: number, code: '012345' }, randomUUID(), ''), { code: 'PHONE_CODE_INVALID' })
  await phone.reviews.update(review.userId, { revision: 0, enabled: true, code: '654321' }, admin)
  await assert.rejects(identity.authenticate(login.token), { code: 'UNAUTHENTICATED' })
  await assert.rejects(phone.verify({ phone: number, code: '012345' }, randomUUID(), ''), { code: 'PHONE_CODE_INVALID' })
  const resetLogin = await phone.verify({ phone: number, code: '654321', id: sent.id }, randomUUID(), '')
  assert.ok('token' in resetLogin)
  await phone.reviews.update(review.userId, { revision: 1, enabled: false, code: '' }, admin)
  await assert.rejects(identity.authenticate(resetLogin.token), { code: 'UNAUTHENTICATED' })
  await assert.rejects(phone.verify({ phone: number, code: '654321' }, randomUUID(), ''), { code: 'PHONE_CODE_INVALID' })
  await assert.rejects(phone.send({ phone: number }, randomUUID()), { code: 'PHONE_CODE_INVALID' })
  assert.equal(await phone.loginAvailable(), false)
  await assert.rejects(phone.verify({ phone: '13900003003', code: '654321' }, randomUUID(), ''), { code: 'SMS_DISABLED' })
  const ordinarySms = new PhoneLoginService(identity, randomBytes(32), () => ({ accessKeyId: 'test', accessKeySecret: 'test', signName: 'test', templateCode: 'SMS_123', codeParameter: 'code', dailyLimit: 100 }), async () => {
    sends++
  })
  await assert.rejects(ordinarySms.verify({ phone: '13900003003', code: '654321', id: randomUUID() }, randomUUID(), ''), { code: 'PHONE_CODE_INVALID' })
  assert.equal((await identity.authenticate(outsider.token)).user.id, outsider.user.id, 'review reset and disable do not revoke real users')
  assert.equal(await source.getRepository(AppUserEntity).countBy({ id: In(users) }), 2)
  console.info('Review account fixed-code login, no SMS/code disclosure, lockout, reset/revocation, disable and real-account isolation passed')
} finally {
  if (users.length) {
    await source.getRepository(ReviewAccount).delete({ userId: In(users) })
    await source.getRepository(CredentialAccount).delete({ userId: In(users) })
    await source.getRepository(UserSessionEntity).delete({ userId: In(users) })
    await cleanupUsers(source, users)
    await source.getRepository(AppUserEntity).delete({ id: In(users) })
  }
  if (creds.length) {
    await source.getRepository(LoginCredential).delete({ id: In(creds) })
  }
  await source.destroy()
}
