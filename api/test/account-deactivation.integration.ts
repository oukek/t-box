import type { PrivateMediaPort } from '@t-box/server-foundation/persistence/private-media'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { BabyCare } from '@t-box/baby-diary-server/care'
import { BabyDomain } from '@t-box/baby-diary-server/domain'
import { BabyRecords } from '@t-box/baby-diary-server/records'
import { BabySharing } from '@t-box/baby-diary-server/sharing'
import { RecordService } from '@t-box/ledger-server/features/records'
import { FinanceService } from '@t-box/ledger-server/finance/service'
import { LedgerAccess } from '@t-box/ledger-server/ledgers/access'
import { createLedgerRows } from '@t-box/ledger-server/ledgers/create'
import { LedgerService } from '@t-box/ledger-server/ledgers/service'
import { StatisticsService } from '@t-box/ledger-server/statistics/service'
import { AppUserEntity, UserSessionEntity } from '@t-box/server-foundation/persistence/identity-entities'
import { createConnection } from 'mysql2/promise'
import { projects } from '../../apps/shop-tools/server/src/projects.js'
import { createVault, digest } from '../src/admin/crypto.js'
import { ApplicationPlatform } from '../src/application-platform/service.js'
import { dispatchAccountLifecycle } from '../src/applications/account-lifecycle.js'
import { getConfig } from '../src/config.js'
import { createDataSource } from '../src/db/data-source.js'
import { initializeDatabase } from '../src/db/initialize.js'
import { databaseSchemas } from '../src/db/schema/index.js'
import { CredentialAccount } from '../src/identity/account-entities.js'
import { AccountDeactivation, DeactivationTicket } from '../src/identity/deactivation-entities.js'
import { PhoneRate } from '../src/identity/phone-entities.js'
import { PhoneLoginService } from '../src/identity/phone.js'
import { IdentityService } from '../src/identity/service.js'
import { WechatAccountConfiguration } from '../src/identity/wechat-configuration.js'
import { WechatLoginService } from '../src/identity/wechat-login.js'
import { ResourceService } from '../src/resources/service.js'
import { ResourceStorageRegistry } from '../src/resources/storage.js'
import { assertDisposableDatabase } from './fixtures.js'

const config = getConfig().mysql
assertDisposableDatabase(config.database)
const { database: _database, ...options } = config
const admin = await createConnection(options)
const database = 't_box_test_deactivate_' + randomUUID().replaceAll('-', '')
await admin.query(`CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`)
const source = await createDataSource({ ...config, database }).initialize()
try {
  await initializeDatabase(source, databaseSchemas)
  assert.equal((await initializeDatabase(source, databaseSchemas)).upgraded, 0)
  let failDeactivation = false
  const identity = new IdentityService(source, (db, userId) => createLedgerRows(db, userId, { name: '独立账本', template: 'daily' }), 'wechat', async (db, userId) => {
    await dispatchAccountLifecycle('deactivated', db, userId)
    if (failDeactivation) {
      throw new Error('injected application failure')
    }
  })
  const key = randomBytes(32)
  const codes = new Map<string, string>()
  const phone = new PhoneLoginService(identity, key, () => ({ accessKeyId: 'test', accessKeySecret: 'test', signName: 'test', templateCode: 'SMS_123', codeParameter: 'code', dailyLimit: 100 }), async (_, number, code) => {
    codes.set(number, code)
  })
  const number = '13900004001'
  const phoneProof = async (actor?: Awaited<ReturnType<typeof identity.authenticate>>) => {
    await source.getRepository(PhoneRate).clear()
    const challenge = await phone.send({ phone: number }, randomUUID(), actor)
    return phone.verify({ phone: number, id: challenge.id, code: codes.get(number) }, randomUUID(), 'test', actor)
  }
  const wxConfig = new WechatAccountConfiguration(source, createVault(key))
  await wxConfig.save({ enabled: true, appId: 'wx1234567890abcdef', appSecret: 'fixtureSecret1234567890', frontendUrl: 'https://example.com', revision: 0 }, randomUUID())
  const wx = new WechatLoginService(wxConfig, identity, async (input) => {
    const url = new URL(String(input))
    return url.pathname.endsWith('access_token')
      ? Response.json({ openid: 'test_openid', unionid: 'test_unionid', access_token: 'fixture', scope: 'snsapi_userinfo' })
      : Response.json({ openid: 'test_openid', unionid: 'test_unionid', nickname: '微信账号' })
  })
  const wechatLogin = async () => {
    const secret = randomBytes(32).toString('hex')
    const flow = await wx.start({ kind: 'login', secret }, randomUUID(), 'test')
    return wx.exchange({ id: flow.id, secret, state: flow.state, code: randomUUID() })
  }
  const aLogin = await phoneProof()
  assert.ok('token' in aLogin)
  const a = await identity.authenticate(aLogin.token)
  const bLogin = await wechatLogin()
  const b = await identity.authenticate(bLogin.session!.token)
  const binding = await phoneProof(b)
  assert.ok('binding' in binding)
  await identity.accounts.redeem({ ticket: binding.binding.ticket }, b)
  const choice = await phoneProof()
  assert.ok('selection' in choice)
  assert.equal(choice.selection.accounts.length, 2)
  const bLinks = await source.getRepository(CredentialAccount).findBy({ userId: b.user.id })
  const bBefore = await source.query('SELECT * FROM app_users WHERE id=?', [b.user.id])

  const subject = digest(`todo:${a.user.id}`)
  await source.query('INSERT INTO todo_owners(subject,generation,active,releaseId) VALUES(?,1,TRUE,?)', [subject, 'fixture'])
  await source.query('INSERT INTO todo_entries(subject,id,revision,created,item) VALUES(?,?,1,?,?)', [subject, 'kept', new Date().toISOString(), JSON.stringify({ secret: 'old data stays with old subject' })])
  await source.query('INSERT INTO moments_shares(digest,subject,target,revision,expires,entries) VALUES(?,?,?,1,?,?)', [digest('share'), digest(`moments:${a.user.id}`), 'kept', '2099-01-01', '[]'])
  const bytes = new Map<string, Buffer>()
  let removals = 0
  const resources = new ResourceService(source, '', new ResourceStorageRegistry('fixture', [{ id: 'fixture', storage: {
    origin: 'https://example.com',
    write: async (id, value) => {
      bytes.set(id, value)
    },
    read: async (id) => bytes.get(id)!,
    remove: async () => {
      removals++
    },
  } }]))
  const resource = await resources.create(a, '保留.txt', Buffer.from('retained public bytes'))
  const access = new LedgerAccess(source, identity)
  const ledgers = new LedgerService(access)
  const finance = new FinanceService(access, new StatisticsService(access))
  const [{ id: sharedBook }] = await source.query('SELECT id FROM ledgers WHERE owner_id=? LIMIT 1', [b.user.id])
  await source.query('INSERT INTO ledger_members(ledger_id,user_id,role,joined_at) VALUES(?,?,\'editor\',UTC_TIMESTAMP(3))', [sharedBook, a.user.id])
  const [{ id: category }] = await source.query('SELECT id FROM bill_categories WHERE ledger_id=? AND type=\'expense\' LIMIT 1', [sharedBook])
  await finance.createBill(a, sharedBook, randomUUID(), { type: 'expense', amount: '123.45', category, date: '2026-12-03', note: '保留对账记录' })
  const [{ id: billId }] = await source.query('SELECT id FROM bills WHERE ledger_id=?', [sharedBook])
  const shopA = digest(`shop-tools:${a.user.id}`)
  const shopB = digest(`shop-tools:${b.user.id}`)
  await source.query('INSERT INTO shop_tools_projects(id,name) VALUES(?,?)', [shopB, '共享项目'])
  await source.query('INSERT INTO shop_tools_members(project,subject,name,role) VALUES(?,?,?,?),(?,?,?,?)', [shopB, shopA, '原录入人', 'editor', shopB, shopB, '正常成员', 'owner'])
  const babyA = digest(`baby-diary:${a.user.id}`)
  const babyB = digest(`baby-diary:${b.user.id}`)
  const babyId = randomUUID()
  await source.query('INSERT INTO baby_diary_babies(id,name,sex,timezone,owner_subject,archived,revision,created_at,updated_at) VALUES(?,?,\'unknown\',\'Asia/Shanghai\',?,FALSE,1,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))', [babyId, '共享家庭', babyB])
  await source.query('INSERT INTO baby_diary_members(baby_id,subject,display_name,role,scopes,allow_export,joined_at) VALUES(?,?,?,?,JSON_ARRAY(),FALSE,UTC_TIMESTAMP(3)),(?,?,?,?,JSON_ARRAY(),FALSE,UTC_TIMESTAMP(3))', [babyId, babyA, '原录入人', 'editor', babyId, babyB, '正常成员', 'owner'])
  await source.query('INSERT INTO baby_diary_records(id,baby_id,kind,date,title,text,tags,asset_ids,visibility,method,author,author_name,revision,created_at,updated_at) VALUES(?,?,\'diary\',\'2026-12-03\',\'原日记\',\'保留正文\',JSON_ARRAY(),JSON_ARRAY(),\'members\',\'unspecified\',?,\'原录入人\',1,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))', [randomUUID(), babyId, babyA])
  await source.query('INSERT INTO baby_diary_care(id,baby_id,kind,occurred_at,ended_at,state,note,author,author_name,revision,created_at,updated_at) VALUES(?,?,\'sleep\',\'2026-12-03 01:00:00\',\'2026-12-03 02:00:00\',\'completed\',\'保留睡眠记录\',?,\'原录入人\',1,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))', [randomUUID(), babyId, babyA])
  for (const table of ['notes_entries', 'moments_entries']) {
    const appId = table === 'notes_entries' ? 'notes' : 'moments'
    if (table === 'notes_entries') {
      await source.query('INSERT INTO notes_entries(subject,id,revision,updated,item) VALUES(?,?,1,?,?)', [digest(`${appId}:${a.user.id}`), 'retained', new Date().toISOString(), JSON.stringify({ content: '保留原内容' })])
    } else {
      await source.query('INSERT INTO moments_entries(subject,id,revision,created,item) VALUES(?,?,1,?,?)', [digest(`${appId}:${a.user.id}`), 'retained', new Date().toISOString(), JSON.stringify({ content: '保留原内容' })])
    }
  }
  const businessSnapshot = async () => ({
    ledgers: await source.query('SELECT * FROM ledgers WHERE owner_id IN (?,?) ORDER BY id', [a.user.id, b.user.id]),
    members: await source.query('SELECT * FROM ledger_members WHERE user_id IN (?,?) ORDER BY ledger_id,user_id', [a.user.id, b.user.id]),
    todo: await source.query('SELECT * FROM todo_entries WHERE subject=?', [subject]),
    files: await source.query('SELECT * FROM resources WHERE user_id=?', [a.user.id]),
    bills: await source.query('SELECT * FROM bills WHERE ledger_id=?', [sharedBook]),
    totals: await source.query('SELECT SUM(amount) AS amount,COUNT(*) AS count FROM bills WHERE ledger_id=? AND deleted_at IS NULL', [sharedBook]),
    shopMembers: await source.query('SELECT * FROM shop_tools_members WHERE project=? ORDER BY subject', [shopB]),
    babyMembers: await source.query('SELECT * FROM baby_diary_members WHERE baby_id=? ORDER BY subject', [babyId]),
    babyRecords: await source.query('SELECT * FROM baby_diary_records WHERE baby_id=?', [babyId]),
    babyCare: await source.query('SELECT * FROM baby_diary_care WHERE baby_id=?', [babyId]),
    notes: await source.query('SELECT * FROM notes_entries WHERE subject=?', [digest(`notes:${a.user.id}`)]),
    moments: await source.query('SELECT * FROM moments_entries WHERE subject=?', [digest(`moments:${a.user.id}`)]),
  })
  const retained = await businessSnapshot()
  const expired = await identity.deactivation.prepare(a)
  await source.getRepository(DeactivationTicket).update({ hash: digest(expired.ticket) }, { expiresAt: new Date(0) })
  const payload = (proof: { ticket: string }, userId = a.user.id) => ({ ticket: proof.ticket, userId, confirmation: '永久停用' })
  await assert.rejects(identity.deactivation.confirm(payload(expired), a), { code: 'INVALID_ARGUMENTS' })
  const proof = await identity.deactivation.prepare(a)
  await assert.rejects(identity.deactivation.confirm(payload(proof, b.user.id), a), { code: 'INVALID_ARGUMENTS' })
  await assert.rejects(identity.deactivation.confirm(payload(proof, b.user.id), b), { code: 'INVALID_ARGUMENTS' })
  await assert.rejects(identity.deactivation.confirm({ ...payload(proof), confirmation: '注销' }, a), { code: 'INVALID_ARGUMENTS' })
  failDeactivation = true
  const authBefore = await source.query('SELECT * FROM credential_accounts WHERE user_id=? ORDER BY credential_id', [a.user.id])
  const ownersBefore = await source.query('SELECT * FROM todo_owners WHERE subject=?', [subject])
  await assert.rejects(identity.deactivation.confirm(payload(proof), a), /injected application failure/)
  assert.deepEqual(await businessSnapshot(), retained)
  assert.deepEqual(await source.query('SELECT * FROM credential_accounts WHERE user_id=? ORDER BY credential_id', [a.user.id]), authBefore)
  assert.deepEqual(await source.query('SELECT * FROM todo_owners WHERE subject=?', [subject]), ownersBefore)
  assert.equal(await source.getRepository(AccountDeactivation).countBy({ userId: a.user.id }), 0)
  await identity.authenticate(aLogin.token)
  failDeactivation = false
  const parallel = await Promise.allSettled([identity.deactivation.confirm(payload(proof), a), identity.deactivation.confirm(payload(proof), a)])
  assert.equal(parallel.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal(await source.getRepository(AccountDeactivation).countBy({ userId: a.user.id }), 1)
  const stoppedOwner = await source.query('SELECT * FROM todo_owners WHERE subject=?', [subject])
  await source.transaction((db) => dispatchAccountLifecycle('deactivated', db, a.user.id))
  assert.deepEqual(await source.query('SELECT * FROM todo_owners WHERE subject=?', [subject]), stoppedOwner)
  assert.deepEqual(await businessSnapshot(), retained)

  await assert.rejects(identity.authenticate(aLogin.token), { code: 'UNAUTHENTICATED' })
  await assert.rejects(identity.accounts.redeem({ ticket: choice.selection.ticket, userId: a.user.id }), { code: 'ACCOUNT_CHOICE_INVALID' })
  assert.equal(await source.getRepository(UserSessionEntity).countBy({ userId: a.user.id }), 0)
  assert.equal(await source.getRepository(CredentialAccount).countBy({ userId: a.user.id }), 0)
  assert.deepEqual(await businessSnapshot(), retained, 'business rows, shared membership and file metadata are retained unchanged')
  assert.equal(removals, 0, 'per user request, no public-file removal or ACL revocation')
  assert.equal(bytes.get(resource.id)?.toString(), 'retained public bytes')
  assert.equal(Number((await source.query('SELECT active FROM todo_owners WHERE subject=?', [subject]))[0].active), 0)
  assert.equal((await source.query('SELECT * FROM moments_shares WHERE subject=?', [digest(`moments:${a.user.id}`)])).length, 0)
  assert.deepEqual(await source.query('SELECT * FROM app_users WHERE id=?', [b.user.id]), bBefore)
  assert.deepEqual(await source.getRepository(CredentialAccount).findBy({ userId: b.user.id }), bLinks)
  assert.equal((await identity.authenticate(bLogin.session!.token)).user.id, b.user.id)
  const markedMembers = await ledgers.members(b, sharedBook)
  assert.equal(markedMembers.find((m) => m.userId === a.user.id)?.nickname, a.user.nickname + '（账号已永久停用）')
  assert.equal(markedMembers.find((m) => m.userId === b.user.id)?.nickname, b.user.nickname)
  const detail = await new RecordService(finance).detail(b, sharedBook, billId)
  assert.equal(detail.creator, a.user.nickname + '（账号已永久停用）')
  assert.equal(detail.bill.amount, '123.45')
  assert.ok((await ledgers.history(b, sharedBook)).some((r) => 'actor' in r && r.actor === a.user.nickname + '（账号已永久停用）'))
  await assert.rejects(ledgers.transfer(b, sharedBook, { userId: a.user.id }))
  const babyMembers = await new BabySharing(new BabyDomain(source, {} as PrivateMediaPort)).members(babyB, { babyId })
  assert.equal(babyMembers.find((m) => m.subject === babyA)?.displayName, '原录入人（账号已永久停用）')
  const domain = new BabyDomain(source, {} as PrivateMediaPort)
  const diary = await new BabyRecords(domain).list(babyB, { babyId })
  assert.equal(diary.records[0]?.authorName, '原录入人（账号已永久停用）')
  assert.equal(diary.records[0]?.text, '保留正文')
  const care = await new BabyCare(domain).list(babyB, { babyId, from: '2026-12-03', to: '2026-12-03' })
  assert.equal(care.records[0]?.authorName, '原录入人（账号已永久停用）')
  assert.equal(care.records[0]?.note, '保留睡眠记录')
  const shopMembers = await source.transaction((db) => projects(db, { subject: shopB, arguments: { action: 'members', projectId: shopB } } as Parameters<typeof projects>[1]))
  assert.ok(shopMembers && 'members' in shopMembers)
  assert.ok(shopMembers.members)
  assert.equal(shopMembers.members.find((m) => m.subject === shopA)?.name, '原录入人（账号已永久停用）')
  assert.deepEqual(await businessSnapshot(), retained, 'member labels are read-time projections; amounts, author IDs and stored member names stay unchanged')
  const surviving = await phoneProof()
  assert.ok('token' in surviving)
  assert.equal(surviving.user.id, b.user.id, 'shared phone still logs into surviving account')
  assert.equal((await wechatLogin()).session?.user.id, b.user.id)

  // An accidental enabled flag change cannot override the irreversible tombstone.
  await source.getRepository(AppUserEntity).update({ id: a.user.id }, { enabled: true })
  await assert.rejects(source.transaction((db) => identity.session(db, a.user)), { code: 'UNAUTHENTICATED' })
  await assert.rejects(identity.accounts.user(source.manager, a.user.id), { code: 'UNAUTHENTICATED' })
  await assert.rejects(new ApplicationPlatform(source, []).bootstrap(a.user.id), { code: 'UNAUTHENTICATED' })
  await assert.rejects(resources.get(a, resource.id), { code: 'UNAUTHENTICATED' })
  await source.getRepository(AppUserEntity).update({ id: a.user.id }, { enabled: false })
  const bProof = await identity.deactivation.prepare(b)
  await identity.deactivation.confirm(payload(bProof, b.user.id), b)
  const freshPhone = await phoneProof()
  assert.ok('token' in freshPhone)
  const freshWx = await wechatLogin()
  for (const id of [freshPhone.user.id, freshWx.session!.user.id]) {
    assert.ok(![a.user.id, b.user.id].includes(id), 're-registration must allocate a new UUID')
    assert.equal((await source.query('SELECT * FROM todo_entries WHERE subject=?', [digest(`todo:${id}`)])).length, 0)
  }
  const freshActor = await identity.authenticate(freshPhone.token)
  const oldLedger = (retained.ledgers as { id: string }[])[0]!
  await assert.rejects(new LedgerAccess(source, identity).check(freshActor, oldLedger.id), { code: 'LEDGER_NOT_FOUND' })
  await assert.rejects(resources.get(freshActor, resource.id), { code: 'RESOURCE_NOT_FOUND' })
  assert.deepEqual(await businessSnapshot(), retained)

  const reviewNumber = '13900004002'
  const administrator = randomUUID()
  const [review] = await phone.reviews.create({ phone: reviewNumber, code: '012345', nickname: '审核' }, administrator)
  const reviewLogin = await phone.verify({ phone: reviewNumber, code: '012345' }, randomUUID(), 'test')
  assert.ok('token' in reviewLogin)
  const reviewActor = await identity.authenticate(reviewLogin.token)
  const reviewProof = await identity.deactivation.prepare(reviewActor)
  await identity.deactivation.confirm(payload(reviewProof, reviewActor.user.id), reviewActor)
  await assert.rejects(phone.reviews.update(review!.userId, { enabled: true, revision: 1, code: '654321' }, administrator), { code: 'REVIEW_ACCOUNT_INVALID' })
  await assert.rejects(phone.verify({ phone: reviewNumber, code: '012345' }, randomUUID(), 'test'), { code: 'PHONE_CODE_INVALID' })
  const [replacement] = await phone.reviews.create({ phone: reviewNumber, code: '654321', nickname: '新审核' }, administrator)
  assert.notEqual(replacement!.userId, review!.userId)
  const newReviewLogin = await phone.verify({ phone: reviewNumber, code: '654321' }, randomUUID(), 'test')
  assert.ok('token' in newReviewLogin)
  assert.equal(newReviewLogin.user.id, replacement!.userId)
  console.info('Permanent deactivation: transaction rollback, idempotent app hooks, scoped revocation, retained data/public files, replay/concurrency, immutable state, fresh phone/WeChat IDs and review recreation passed')
} finally {
  await source.destroy()
  await admin.query(`DROP DATABASE \`${database}\``)
  await admin.end()
}
