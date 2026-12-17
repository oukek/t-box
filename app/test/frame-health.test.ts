import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ref } from 'vue'
import { observeFrame } from '../src/core/app-runtime/frameHealth'

const page = Object.assign(new EventTarget(), { hidden: false })
Object.assign(globalThis, { document: page })

test('a stalled window can recover without remounting and stale replies cannot clear the warning', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const probes: string[] = []
  let stalled = false
  const health = observeFrame({
    visible: () => true,
    stalled(value) {
      stalled = value
    },
  }, (id) => probes.push(id))
  t.mock.timers.tick(4000)
  assert.equal(stalled, false)
  t.mock.timers.tick(4000)
  assert.equal(stalled, true)
  health.alive(probes[0])
  assert.equal(stalled, true)
  health.alive(probes.at(-1))
  assert.equal(stalled, false)
  health.stop()
  t.mock.timers.tick(4000)
  assert.equal(probes.length, 3)
})

test('minimization, host backgrounding and disposal cancel outstanding probes', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const visible = ref(true)
  let count = 0
  const health = observeFrame({
    visible: () => visible.value,
    stalled: (value) => assert.equal(value, false),
  }, () => count++)
  t.mock.timers.tick(4000)
  visible.value = false
  t.mock.timers.tick(40000)
  assert.equal(count, 2)
  visible.value = true
  page.hidden = true
  page.dispatchEvent(new Event('visibilitychange'))
  t.mock.timers.tick(40000)
  assert.equal(count, 3)
  page.hidden = false
  page.dispatchEvent(new Event('visibilitychange'))
  t.mock.timers.tick(4000)
  health.stop()
  visible.value = false
  visible.value = true
  page.dispatchEvent(new Event('visibilitychange'))
  assert.equal(count, 5)
})
