import assert from 'node:assert/strict'
import { test } from 'node:test'
import { startupQueue } from '../src/core/app-runtime/startupQueue'

test('startup prefers newly visible windows, cancels waiters and releases permits once', async () => {
  const acquire = startupQueue(1)
  const controller = new AbortController()
  const open = new AbortController()
  const held = await acquire(controller.signal, () => true)
  const order: string[] = []
  const background = acquire(open.signal, () => false).then((release) => {
    order.push('background')
    release()
  })
  const cancelled = new AbortController()
  const waiting = acquire(cancelled.signal, () => true)
  cancelled.abort()
  await assert.rejects(waiting, { name: 'AbortError' })
  await assert.rejects(acquire(cancelled.signal, () => true), { name: 'AbortError' })
  const visible = acquire(open.signal, () => true)
  controller.abort()
  held()
  const release = await visible
  assert.deepEqual(order, [])
  release()
  await background
  assert.deepEqual(order, ['background'])
})

test('a slow mobile navigation admits one peer after two seconds, without opening the entire queue', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const acquire = startupQueue(1, 2000)
  const { signal } = new AbortController()
  const first = await acquire(signal, () => true)
  const admitted: number[] = []
  const start = (id: number) => acquire(signal, () => true).then((release) => {
    admitted.push(id)
    return release
  })
  const second = start(2)
  t.mock.timers.tick(1999)
  const third = start(3)
  await Promise.resolve()
  assert.deepEqual(admitted, [])
  t.mock.timers.tick(1)
  const release = await second
  t.mock.timers.tick(5000)
  await Promise.resolve()
  assert.deepEqual(admitted, [2])
  first()
  release()
  const last = await third
  last()
  assert.deepEqual(admitted, [2, 3])
})
