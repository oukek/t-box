import type { Delivery, Transport } from '../src/notifications/transport.js'
import assert from 'node:assert/strict'
import { createECDH, randomBytes, randomUUID } from 'node:crypto'
import { createConnection } from 'mysql2/promise'
import { generateRequestDetails, generateVAPIDKeys } from 'web-push'
import { getConfig } from '../src/config.js'
import { createDataSource } from '../src/db/data-source.js'
import { initializeDatabase } from '../src/db/initialize.js'
import { databaseSchemas } from '../src/db/schema/index.js'
import { IdentityService } from '../src/identity/service.js'
import { PushDispatcher } from '../src/notifications/push.js'
import { NotificationService } from '../src/notifications/service.js'
import { pushTransport, subscription } from '../src/notifications/transport.js'

const { database, ...options } = getConfig().mysql
assert.match(database, /^t_box_test_[a-z0-9_]+$/)
const admin = await createConnection(options)
const name = 't_box_test_push_' + randomUUID().replaceAll('-', '')
const source = createDataSource({ ...options, database: name })
await admin.query('CREATE DATABASE ' + name)
try {
  await source.initialize()
  await initializeDatabase(source, databaseSchemas)
  const identity = new IdentityService(source, undefined, 'internal')
  const login = async (username: string) => identity.authenticate((await identity.register({ username, password: 'test123' }, username)).token)
  const a = await login('push_a')
  const b = await login('push_b')
  const inbox = new NotificationService(source)
  const calls: string[] = []
  let outcome: Delivery = 'sent'
  const vapid = generateVAPIDKeys()
  const key = createECDH('prime256v1').generateKeys().toString('base64url')
  const address = { endpoint: 'https://fcm.googleapis.com/test', keys: { p256dh: key, auth: randomBytes(16).toString('base64url') } }
  assert.throws(() => subscription('web', { ...address, endpoint: 'https://example.com/test' }))
  assert.deepEqual(pushTransport({}).config, { web: '', ios: false, mac: false })
  const generated = generateRequestDetails(address, 'sample', { vapidDetails: { ...vapid, subject: 'mailto:test@example.org' } })
  assert.ok(generated.body && !generated.body.includes('sample'))
  const transport: Transport = {
    config: { web: vapid.publicKey, ios: true, mac: true },
    async send(channel, target, id) {
      if ('token' in target && target.token === 'bb'.repeat(32)) {
        calls.push('ipad:' + id)
        return outcome
      }
      calls.push(channel + ':' + id)
      return outcome
    },
  }
  const queue = new PushDispatcher(inbox, transport)
  const web = { address, channel: 'web', muted: [] }
  const native = { channel: 'ios', address: { token: 'aa'.repeat(32) }, muted: [] }
  const publish = (key: string, kind = 'message', actor = a) => inbox.publish(actor.user.id, 'calendar', key, { style: 'info', title: '通知', actions: [{ label: '查看', target: { type: 'system', page: 'resources' } }] }, kind)
  await publish('before')
  const first = await queue.bind(a, web)
  assert.equal(await queue.bind(a, web), first)
  const ios = await queue.bind(a, native)
  const oldTablet = await queue.bind(a, { ...native, address: { token: 'dd'.repeat(32) } })
  const ipad = await queue.bind(a, { ...native, previousBinding: oldTablet, address: { token: 'bb'.repeat(32) } })
  assert.notEqual(oldTablet, ipad)
  const mac = await queue.bind(a, { channel: 'mac', address: { token: 'cc'.repeat(32) }, muted: [] })
  await source.query('SELECT SLEEP(0.01)')
  const item = await publish('first')
  assert.equal((await publish('first')).id, item.id)
  const reminder = await publish('scheduled', 'reminder')
  const read = await publish('read')
  await inbox.read(a, read.id)
  await Promise.all([queue.tick(), new PushDispatcher(inbox, transport).tick()])
  await queue.tick()
  assert.deepEqual(calls.sort(), [
    ...['web', 'ios', 'ipad', 'mac'].flatMap((channel) => [channel + ':' + item.id, channel + ':' + read.id]),
    'web:' + reminder.id,
  ].sort())
  assert.equal((await inbox.detail(a, read.id)).read, true)
  const hidden = await inbox.publish(a.user.id, 'system', 'credits', { style: 'info', title: 'AI 额度不足，请充值', actions: [] })
  await queue.tick()
  assert.deepEqual(calls.filter((call) => call.endsWith(hidden.id)).sort(), ['mac:' + hidden.id, 'web:' + hidden.id])
  const filtered = await inbox.list(a, { ios: true })
  assert.equal(filtered.items.some((x) => x.id === hidden.id), false)
  assert.equal(filtered.unread, (await inbox.list(a)).unread - 1)
  await assert.rejects(inbox.detail(a, hidden.id, true))
  await queue.remove(a, ipad)
  await queue.remove(a, mac)
  calls.length = 0
  await assert.rejects(inbox.detail(b, item.id))
  assert.equal((await inbox.detail(a, item.id)).actions[0]?.target.type, 'system')
  await queue.bind(a, { ...web, muted: ['calendar'] })
  await queue.remove(a, ios)
  const muted = await publish('muted')
  await queue.tick()
  assert.equal(calls.length, 0)
  assert.equal((await inbox.detail(a, muted.id)).read, false)
  await queue.bind(a, web)
  await queue.tick()
  assert.equal(calls.length, 0)
  const second = await queue.bind(b, web)
  assert.notEqual(second, first)
  await queue.remove(a, first)
  await publish('old')
  outcome = 'retry'
  const retry = await publish('retry', 'message', b)
  await queue.tick()
  assert.equal(calls.at(-1), 'web:' + retry.id)
  await queue.tick()
  assert.equal(calls.length, 1)
  await source.query('UPDATE notification_deliveries SET retry_at=UTC_TIMESTAMP(3) WHERE notification_id=?', [retry.id])
  outcome = 'expired'
  await queue.tick()
  assert.equal(calls.length, 2)
  assert.equal((await source.query('SELECT * FROM notification_devices')).length, 0)
  await queue.bind(b, native)
  await publish('loggedOut', 'message', b)
  await source.query('DELETE FROM user_sessions WHERE token_hash=?', [b.sessionHash])
  await new PushDispatcher(inbox, transport).tick()
  assert.equal(calls.length, 2)
  assert.equal((await source.query('SELECT * FROM notification_devices')).length, 0)
  console.log('Push registration, deduplication, routing, mute, retry, expiry and isolation passed')
} finally {
  if (source.isInitialized) {
    await source.destroy()
  }
  await admin.query('DROP DATABASE ' + name)
  await admin.end()
}
