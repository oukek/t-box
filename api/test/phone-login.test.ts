import assert from 'node:assert/strict'
import { createHash, createHmac } from 'node:crypto'
import test from 'node:test'
import { normalizePhone } from '../src/identity/phone.js'
import { sendSms, smsConfiguration } from '../src/identity/sms.js'

const config = { accessKeyId: 'fixture-id', accessKeySecret: 'fixture-secret', signName: '方舟测试', templateCode: 'SMS_123', codeParameter: 'code', dailyLimit: 100 }
test('phone identifiers normalize mainland prefixes and reject ambiguous recipients', () => {
  for (const value of ['13800138000', '+86 13800138000', '0086 138-0013-8000']) {
    assert.equal(normalizePhone(value), '13800138000')
  }
  for (const value of [undefined, 13800138000, '13800138000,13900139000', '+85213800138000', '12345678901', '13800138000\nX']) {
    assert.throws(() => normalizePhone(value))
  }
})
test('SMS is disabled by default and enabled configuration must be complete', () => {
  assert.equal(smsConfiguration({}), undefined)
  assert.throws(() => smsConfiguration({ SMS_ENABLED: 'true' }))
  const env = { SMS_ENABLED: 'true', SMS_ACCESS_KEY_ID: 'id', SMS_ACCESS_KEY_SECRET: 'secret', SMS_SIGN_NAME: '方舟', SMS_TEMPLATE_CODE: 'SMS_123' }
  assert.equal(smsConfiguration(env)?.dailyLimit, 100)
  assert.throws(() => smsConfiguration({ ...env, SMS_DAILY_LIMIT: '0' }))
})
test('SMS signs a fixed HTTPS POST with the actual template body and never retries', async () => {
  let sends = 0
  const transport: typeof fetch = async (url, init) => {
    sends++
    assert.equal(url, 'https://dysmsapi.aliyuncs.com/')
    assert.equal(init?.method, 'POST')
    const fields = new URLSearchParams(String(init?.body))
    assert.equal(fields.get('PhoneNumbers'), '13800138000')
    assert.deepEqual(JSON.parse(fields.get('TemplateParam')!), { code: '012345' })
    assert.equal(fields.get('SignName'), '方舟测试')
    const headers = new Headers(init?.headers)
    const hash = createHash('sha256').update(String(init?.body)).digest('hex')
    assert.equal(headers.get('x-acs-content-sha256'), hash)
    const names = ['content-type', 'host', 'x-acs-action', 'x-acs-content-sha256', 'x-acs-date', 'x-acs-signature-nonce', 'x-acs-version']
    const canonical = `POST\n/\n\n${names.map((n) => `${n}:${headers.get(n)}\n`).join('')}\n${names.join(';')}\n${hash}`
    const stringToSign = 'ACS3-HMAC-SHA256\n' + createHash('sha256').update(canonical).digest('hex')
    const signature = createHmac('sha256', config.accessKeySecret).update(stringToSign).digest('hex')
    assert.equal(headers.get('authorization'), `ACS3-HMAC-SHA256 Credential=fixture-id,SignedHeaders=${names.join(';')},Signature=${signature}`)
    return Response.json({ Code: 'OK' })
  }
  await sendSms(config, '13800138000', '012345', transport)
  assert.equal(sends, 1)
  for (const failed of [async () => Response.json({ Code: 'FAIL', Message: 'sensitive 13800138000' }), async () => {
    throw new Error('fixture-secret')
  }]) {
    let attempts = 0
    await assert.rejects(sendSms(config, '13800138000', '012345', async () => {
      attempts++
      return failed()
    }), (error: Error) => {
      assert.ok(!/13800138000|fixture-secret/.test(error.message))
      return true
    })
    assert.equal(attempts, 1)
  }
})
