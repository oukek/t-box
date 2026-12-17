import assert from 'node:assert/strict'
import test from 'node:test'
import { iframeContainer } from '../src/core/app-runtime/containers/iframe'
import { windowFaults } from '../src/core/app-runtime/windowFaults'

test('renderer exits consume a per-window budget until manual retry', () => {
  const first = windowFaults(() => 0)
  const other = windowFaults(() => 0)
  assert.equal(first.allowRestart(), true)
  assert.equal(first.allowRestart(), true)
  assert.equal(first.allowRestart(), false)
  assert.equal(other.allowRestart(), true)
  first.reset()
  assert.equal(first.allowRestart(), true)
})

test('only exits in the last minute count against automatic recovery', () => {
  let now = 0
  const faults = windowFaults(() => now)
  assert.equal(faults.allowRestart(), true)
  now = 59999
  assert.equal(faults.allowRestart(), true)
  assert.equal(faults.allowRestart(), false)
  now++
  assert.equal(faults.allowRestart(), true)
  assert.equal(faults.allowRestart(), false)
})

test('iframe reports a lost peer but never restarts a deliberately closed window', { timeout: 3000 }, async () => {
  const peers: MessagePort[] = []
  const frame = {
    closest: () => null,
    contentWindow: {
      postMessage(_: object, _origin: string, ports: MessagePort[]) {
        peers.push(...ports)
      },
    },
  } as unknown as HTMLIFrameElement
  const retired = iframeContainer(frame, '*').transport
  const live = iframeContainer(frame, '*').transport
  let unexpected = 0
  retired.start({}, () => {}, () => {
    unexpected++
  })
  retired.close(false)
  try {
    await new Promise<void>((resolve) => {
      live.start({}, () => {}, resolve)
      peers[1]!.close()
    })
    assert.equal(unexpected, 0)
  } finally {
    live.close(false)
  }
})
