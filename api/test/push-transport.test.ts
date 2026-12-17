import assert from 'node:assert/strict'
import { generateKeyPairSync, randomUUID, verify } from 'node:crypto'
import { connect, createServer } from 'node:http2'
import { test } from 'node:test'
import { pushTransport } from '../src/notifications/transport.js'

test('APNs signs ES256, selects platform topics and sends only the opaque inbox id', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const id = randomUUID()
  const token = 'ab'.repeat(32)
  const server = createServer()
  const topics: string[] = []
  server.on('stream', (stream, headers) => {
    const jwt = String(headers.authorization).replace(/^bearer /, '')
    const [head, claims, signature] = jwt.split('.')
    assert.ok(verify('sha256', Buffer.from(head + '.' + claims), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature!, 'base64url')))
    assert.equal(headers[':path'], '/3/device/' + token)
    assert.equal(headers['apns-collapse-id'], id)
    assert.equal(headers['apns-push-type'], 'alert')
    topics.push(String(headers['apns-topic']))
    let body = ''
    stream.on('data', (chunk) => {
      body += chunk
    })
    stream.on('end', () => {
      assert.deepEqual(JSON.parse(body), { aps: { alert: { title: '方舟', body: '你有一条新通知' } }, arkInbox: id })
      stream.respond({ ':status': topics.length === 1 ? 200 : 410 })
      stream.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const transport = pushTransport({
      APNS_TEAM_ID: 'TESTTEAM01',
      APNS_KEY_ID: 'TESTKEY123',
      APNS_PRIVATE_KEY: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
      APNS_IOS_TOPIC: 'test.phone',
      APNS_MAC_TOPIC: 'test.desktop',
      APNS_SANDBOX: 'true',
    }, (url) => {
      assert.equal(url, 'https://api.sandbox.push.apple.com')
      return connect('http://127.0.0.1:' + address.port)
    })
    assert.equal(await transport.send('ios', { token }, id), 'sent')
    assert.equal(await transport.send('mac', { token }, id), 'expired')
    assert.deepEqual(topics, ['test.phone', 'test.desktop'])
  } finally {
    server.close()
  }
})
