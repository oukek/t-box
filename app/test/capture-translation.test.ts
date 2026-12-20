import type { request } from '../src/core/network'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { captureTranslation } from '../src/applications/captureTranslation'

test('native preflight sends no screenshot or source and retries use the same operation key', async () => {
  let loggedIn = false
  const sent: [string, RequestInit & { canShowQuota(): boolean }][] = []
  const send = async (url: string, init: RequestInit & { canShowQuota(): boolean }) => {
    sent.push([url, init])
    return { data: init.body ? { translation: '你好' } : { available: true } }
  }
  const bridge = captureTranslation(send as typeof request, () => loggedIn)
  assert.deepEqual(await bridge.run('sample', ''), { error: 'login' })
  assert.equal(sent.length, 0)
  loggedIn = true
  assert.deepEqual(await bridge.run('sample', ''), { available: true })
  assert.equal(sent[0]![1].body, undefined)
  assert.equal(sent[0]![1].canShowQuota(), false)
  const body = JSON.stringify({ text: 'Hello', target: 'zh-Hans', image: 'discard', token: 'discard' })
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await bridge.run('sample', body), { translation: '你好' })
    const [url, input] = sent.at(-1)!
    assert.equal(url, '/images/capture-translation')
    assert.equal(input.method, 'POST')
    assert.equal(input.body, JSON.stringify({ text: 'Hello', target: 'zh-Hans' }))
    assert.equal(new Headers(input.headers).get('idempotency-key'), 'sample')
  }
  assert.deepEqual(await bridge.run('sample', JSON.stringify({ text: 'a'.repeat(4001), target: 'en' })), { error: 'invalid' })
  assert.equal(sent.length, 3)
})

test('translation abort, sign-out and quota errors suppress old replies and private provider details', async () => {
  let finish!: () => void
  let signal!: AbortSignal
  let loggedIn = true
  const bridge = captureTranslation((async (_path: string, init: { signal: AbortSignal }) => {
    signal = init.signal
    await new Promise<void>((resolve) => {
      finish = resolve
    })
    return { data: { translation: 'old result' } }
  }) as typeof request, () => loggedIn)
  const pending = bridge.run('id', '{"text":"你好","target":"en"}')
  bridge.clear('old-id')
  assert.ok(!signal.aborted)
  bridge.clear('id')
  assert.ok(signal.aborted)
  loggedIn = false
  finish()
  assert.equal(await pending, false)
  for (const [code, expected] of [
    ['QUOTA_INSUFFICIENT', 'quota'],
    ['QUOTA_TASK_LIMIT', 'quota'],
    ['CAPTURE_TRANSLATION_PENDING', 'pending'],
    ['CAPTURE_TRANSLATION_UNCONFIRMED', 'unconfirmed'],
    ['CAPTURE_TRANSLATION_FAILED', 'failed'],
    ['INTERNAL_ERROR', 'unavailable'],
  ]) {
    const fail = captureTranslation(async () => {
      throw Object.assign(new Error('private detail'), { code })
    }, () => true)
    assert.deepEqual(await fail.run('id', ''), { error: expected })
  }
})
