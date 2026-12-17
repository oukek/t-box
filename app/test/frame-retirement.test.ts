import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { removeWindow, retireSessionFrame } from '../src/core/app-runtime/frameRetirement'

test('account teardown disables requests immediately but drains the outgoing channel before removing the frame', { timeout: 5000 }, async () => {
  const dom = new JSDOM('<section><iframe></iframe></section>')
  const { window } = dom
  const channel = new MessageChannel()
  const received: string[] = []
  try {
    // Advance the grace period explicitly. A busy test runner can otherwise
    // expire the timer before Node polls the already queued MessagePort task.
    let expire!: () => void
    const clock = {
      setTimeout(callback: () => void, delay: number) {
        assert.ok(delay > 0 && delay < 1000)
        expire = callback
      },
    }
    Object.assign(globalThis, { window: clock, HTMLElement: window.HTMLElement })
    const container = window.document.querySelector('section')!
    const frame = container.querySelector('iframe')!
    removeWindow(container, () => received.push('ordinary'))
    assert.deepEqual(received, ['ordinary'])
    channel.port1.onmessage = () => received.push('unexpected')
    const delivered = new Promise<void>((resolve) => {
      channel.port2.onmessage = (event) => {
        received.push(event.data)
        resolve()
      }
    })
    channel.port1.postMessage('changed')
    retireSessionFrame(frame, channel)
    assert.equal(channel.port1.onmessage, null)
    channel.port2.postMessage('request')
    const removed = new Promise<void>((resolve) => removeWindow(container, resolve))
    assert.equal(container.inert, true)
    assert.equal(container.style.display, 'none')
    await delivered
    expire()
    await removed
    assert.deepEqual(received, ['ordinary', 'changed'])
  } finally {
    channel.port1.close()
    channel.port2.close()
    window.close()
    Reflect.deleteProperty(globalThis, 'window')
    Reflect.deleteProperty(globalThis, 'HTMLElement')
  }
})
