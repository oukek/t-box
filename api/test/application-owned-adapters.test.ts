import type { CalendarService } from '@t-box/calendar-server'
import type { MomentsService } from '@t-box/moments-server'
import type { ShopCatalog } from '@t-box/shop-tools-server'
import type { TimeService } from '@t-box/time-server'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { calendarNotifications } from '@t-box/calendar-server'
import { momentsRoutes } from '@t-box/moments-server'
import { collectorRoutes } from '@t-box/shop-tools-server'
import { timeNotifications } from '@t-box/time-server'
import { applicationActor } from '../src/application-platform/actor-context.js'
import { creativeServices } from '../src/applications/creative-services.js'

test('application notification adapters retain reminder identities, filters and account context', async () => {
  const calendar = calendarNotifications({ reminders: async (...args: unknown[]) => {
    assert.deepEqual(args, ['account', 'Asia/Shanghai', 42])
    return { reminders: [{ key: 'event:1', at: '2026-12-03', title: '提醒', body: '原内容', destination: { appId: 'calendar', params: {} } }] }
  } } as unknown as CalendarService)
  assert.equal((await calendar.reminders('account', 42))[0]?.key, 'event:1')
  const time = timeNotifications({ list: async (userId: string) => {
    assert.equal(userId, 'account')
    return { timers: ['running', 'completed', 'paused', 'cancelled'].map((status, id) => ({ id: String(id), deadline: '2026-12-03', label: status, status })) }
  } } as unknown as TimeService)
  const reminders = await time.reminders('account', 42)
  assert.deepEqual(reminders.map((row) => row.key), ['time:0:2026-12-03', 'time:1:2026-12-03'])
  assert.equal(reminders[0]?.body, '倒计时已结束')
})
test('app routes retain public URLs and cannot use a browser-provided account subject', async () => {
  const [collector] = collectorRoutes({ collect: async (subject: string, products: unknown) => ({ subject, products }) } as unknown as ShopCatalog)
  assert.equal(collector!.path, '/api/v1/collector/products')
  assert.equal(collector!.access, 'account')
  assert.deepEqual(await collector!.execute({ subject: 'attacker', products: [] }, { subject: 'authenticated' }), { data: { subject: 'authenticated', products: [] } })
  const [share] = momentsRoutes({ readShare: async () => {
    throw Object.assign(new Error('unavailable'), { code: 'MOMENTS_SHARE_UNAVAILABLE' })
  } } as unknown as MomentsService)
  assert.equal(share!.path, '/api/v1/moments/shared')
  assert.equal(share!.bodyLimit, 512)
  assert.deepEqual(await share!.execute({}, { subject: '' }), { status: 404, error: { message: '分享码无效、内容已更新或分享已结束' } })
})

test('generic creative capability stays bound to its registered app and authenticated subject', () => {
  const platform = { applications: { subject: (userId: string, appId: string) => `${appId}:${userId}` } } as unknown as Parameters<typeof creativeServices>[0]
  const invocation = { appId: 'shop-tools', subject: 'shop-tools:user' } as Parameters<typeof creativeServices>[3]
  assert.throws(() => creativeServices(platform, undefined, 'shop-tools', invocation), { code: 'AUTH_REQUIRED' })
  applicationActor.run({ user: { id: 'user', username: 'test', nickname: 'test', createdAt: '' }, sessionHash: 'test' }, () => {
    assert.throws(() => creativeServices(platform, undefined, 'shop-tools', { ...invocation, appId: 'other', subject: 'other:user' }), { code: 'AUTH_REQUIRED' })
    assert.throws(() => creativeServices(platform, undefined, 'shop-tools', { ...invocation, subject: 'shop-tools:another-user' }), { code: 'AUTH_REQUIRED' })
    assert.throws(() => creativeServices(platform, undefined, 'shop-tools', invocation), { code: 'AI_NOT_CONFIGURED' })
  })
})
