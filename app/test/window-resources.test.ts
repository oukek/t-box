import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ref } from 'vue'
import { scheduleWindow } from '../src/core/app-runtime/windowResources'

const host = new EventTarget()
const page = Object.assign(new EventTarget(), { hidden: false })
Object.assign(globalThis, { window: host, document: page })
const pressure = () => host.dispatchEvent(new Event('ark-memory-pressure'))
const settle = () => new Promise((resolve) => setImmediate(resolve))

test('foreground windows sleep with the host but never get evicted by pressure', async () => {
  const states: boolean[] = []
  let attempts = 0
  const stop = scheduleWindow(() => true, {
    sleep: (value) => states.push(value),
    async canRelease() {
      attempts++
      return true
    },
  }, () => assert.fail())
  page.hidden = true
  page.dispatchEvent(new Event('visibilitychange'))
  pressure()
  page.hidden = false
  page.dispatchEvent(new Event('visibilitychange'))
  await settle()
  stop()
  assert.deepEqual(states, [true, false])
  assert.equal(attempts, 0)
})

test('late release approval cannot destroy a resumed, replaced or closed window', async () => {
  const visible = ref(false)
  let accept!: (ok: boolean) => void
  let discarded = 0
  let requests = 0
  const stop = scheduleWindow(() => visible.value, {
    sleep() {},
    canRelease() {
      requests++
      return new Promise<boolean>((resolve) => {
        accept = resolve
      })
    },
  }, () => discarded++)
  pressure()
  pressure()
  visible.value = true
  visible.value = false
  accept(true)
  await settle()
  pressure()
  stop()
  accept(true)
  await settle()
  pressure()
  assert.equal(requests, 2)
  assert.equal(discarded, 0)
})

test('only explicit release approval frees the frame, even on repeated warnings', async () => {
  const discarded: number[] = []
  const stops = [undefined, async () => false, async () => {
    throw new Error('timeout')
  }, async () => true]
    .map((canRelease, index) => scheduleWindow(() => false, { sleep() {}, canRelease }, () => discarded.push(index)))
  pressure()
  await settle()
  pressure()
  await settle()
  stops.forEach((stop) => stop())
  assert.deepEqual(discarded, [3])
})

test('simultaneous grace deadlines retain three warm windows and release the oldest first', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const discarded: number[] = []
  const states: boolean[] = []
  const answer = Promise.withResolvers<boolean>()
  const stops = Array.from({ length: 4 }, (_, index) => scheduleWindow(() => false, {
    sleep: (value) => states.push(value),
    canRelease: () => answer.promise,
  }, () => discarded.push(index)))
  t.mock.timers.tick(14999)
  assert.deepEqual(states, [])
  t.mock.timers.tick(1)
  await settle()
  answer.resolve(true)
  await settle()
  stops.forEach((stop) => stop())
  assert.deepEqual(states, [true, true, true, true])
  assert.deepEqual(discarded, [0])
})

test('mobile budget retains a protected window and reclaims a clean sibling only after grace', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const discarded: number[] = []
  const stops = [false, true].map((safe, index) => scheduleWindow(() => false, {
    sleep() {},
    canRelease: async () => safe,
  }, () => discarded.push(index), 1))
  t.mock.timers.tick(14999)
  await settle()
  assert.deepEqual(discarded, [])
  t.mock.timers.tick(1)
  await settle()
  stops.forEach((stop) => stop())
  assert.deepEqual(discarded, [1])
})

test('a separate macOS panel stays live when the desktop shell is hidden', () => {
  const states: boolean[] = []
  const stop = scheduleWindow(() => true, { sleep: (state) => states.push(state) }, () => assert.fail(), 2, true)
  page.hidden = true
  page.dispatchEvent(new Event('visibilitychange'))
  page.hidden = false
  page.dispatchEvent(new Event('visibilitychange'))
  stop()
  assert.deepEqual(states, [])
})
