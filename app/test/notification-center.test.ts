import type { SystemNotification } from '@t-box/app-contracts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { JSDOM } from 'jsdom'
import { alertsEnabled, loadNotificationPreferences, saveAlertsEnabled } from '../../packages/device-reminders/src/preferences'
import { notificationGroups, uniqueNotifications } from '../src/features/notifications/groups'

function notice(sourceAppId: string, id: string, read = false): SystemNotification {
  return { id, sourceAppId, read, title: '同名提醒', kind: 'reminder', style: 'info', actions: [], createdAt: new Date().toISOString(), readAt: null }
}

test('overlapping pages preserve newest read state and group by application, never by title', () => {
  const items = uniqueNotifications([notice('calendar', 'one', true), notice('time', 'two'), notice('calendar', 'three'), notice('calendar', 'one')])
  assert.deepEqual(notificationGroups(items).map(({ id, rows, unread }) => [id, rows.map((row) => row.id), unread]), [
    ['calendar', ['one', 'three'], 1],
    ['time', ['two'], 1],
  ])
})

test('device alerts persist by account without hiding incoming inbox rows', () => {
  const dom = new JSDOM('', { url: 'https://host.test/' })
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: dom.window.localStorage })
  try {
    loadNotificationPreferences('a')
    assert.equal(saveAlertsEnabled('a', 'calendar', false), true)
    assert.equal(alertsEnabled('time'), true)
    assert.equal(alertsEnabled('calendar'), false)
    assert.equal(notificationGroups([notice('calendar', 'new')])[0]?.unread, 1)
    loadNotificationPreferences('b')
    assert.equal(alertsEnabled('calendar'), true)
    assert.equal(saveAlertsEnabled('a', 'calendar', true), false)
    loadNotificationPreferences('a')
    assert.equal(alertsEnabled('calendar'), false)
    assert.equal(saveAlertsEnabled('a', 'calendar', true), true)
    assert.equal(alertsEnabled('calendar'), true)
  } finally {
    loadNotificationPreferences('')
    if (original) {
      Object.defineProperty(globalThis, 'localStorage', original)
    } else {
      Reflect.deleteProperty(globalThis, 'localStorage')
    }
    dom.window.close()
  }
})
