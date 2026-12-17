import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { hostPushWorker } from './push-worker.mjs'

test('host push shows only a generic alert, focuses the host or opens its own scope', async () => {
  const events = {}
  const calls = []
  const windows = []
  runInNewContext(`(${hostPushWorker.toString()})()`, {
    URL,
    addEventListener: (type, handler) => {
      events[type] = handler
    },
    registration: {
      scope: 'https://host.test/ark/',
      showNotification: async (_, options) => calls.push(options),
    },
    clients: {
      matchAll: async () => windows,
      openWindow: async (url) => calls.push(url),
    },
  })
  const send = async (type, data) => {
    let pending
    events[type]({ ...data, waitUntil(promise) {
      pending = promise
    } })
    await pending
  }
  await send('push', { data: { json: () => ({ arkInbox: '../../other' }) } })
  assert.equal(calls.length, 0)
  const arkInbox = randomUUID()
  await send('push', { data: { json: () => ({ arkInbox, title: 'secret', url: 'https://other.test/' }) } })
  const [notification] = calls
  assert.equal(notification.tag, 'ark-' + arkInbox)
  assert.equal(JSON.stringify(notification.data), JSON.stringify({ arkInbox }))
  assert.ok(!JSON.stringify(notification).includes('secret'))
  notification.close = () => {}
  windows.push({ frameType: 'nested', url: 'https://host.test/ark/' })
  await send('notificationclick', { notification })
  assert.equal(calls.pop(), 'https://host.test/ark/?arkInbox=' + arkInbox)
  windows.push({ frameType: 'top-level', url: 'https://host.test/ark/#/home', focus: async () => calls.push('focused'), postMessage: (data) => calls.push(data.arkInbox) })
  await send('notificationclick', { notification })
  assert.deepEqual(calls.slice(1), ['focused', arkInbox])
})
