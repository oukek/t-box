import type { ClientHttp2Session } from 'node:http2'
import type { PushSubscription } from 'web-push'
import { createECDH, createPrivateKey, sign } from 'node:crypto'
import { connect } from 'node:http2'
import { sendNotification } from 'web-push'
import { ErrorCode } from '../error-codes.js'

export type Channel = 'web' | 'ios' | 'mac'
export type Subscription = PushSubscription | { token: string }
export type Delivery = 'sent' | 'expired' | 'retry' | 'invalid'
export interface Transport {
  config: { web: string, ios: boolean, mac: boolean }
  send: (channel: Channel, address: Subscription, id: string) => Promise<Delivery>
}
function valid(condition: unknown): asserts condition {
  if (!condition) {
    throw ErrorCode.INVALID_ARGUMENTS('推送订阅无效')
  }
}

export function subscription(channel: Channel, input: unknown): Subscription {
  valid(input && typeof input === 'object')
  const { token, endpoint, keys } = input as Record<string, unknown>
  if (channel !== 'web') {
    valid(typeof token === 'string' && /^(?:[a-f0-9]{2}){16,256}$/.test(token))
    return { token }
  }
  valid(typeof endpoint === 'string' && endpoint.length <= 2048 && URL.canParse(endpoint))
  const url = new URL(endpoint)
  const allowed = ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com']
  valid(url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.hash &&
    (allowed.includes(url.hostname) || url.hostname.endsWith('.notify.windows.com')))
  valid(keys && typeof keys === 'object')
  const { p256dh, auth } = keys as Record<string, unknown>
  valid(typeof auth === 'string' && /^[\w-]{22}$/.test(auth) && typeof p256dh === 'string' && /^[\w-]{87}$/.test(p256dh))
  const curve = createECDH('prime256v1')
  curve.generateKeys()
  try {
    curve.computeSecret(Buffer.from(p256dh, 'base64url'))
  } catch {
    valid(false)
  }
  return { endpoint: url.href, keys: { p256dh, auth } }
}

type Dial = (url: string) => ClientHttp2Session
function apple(env: NodeJS.ProcessEnv, dial: Dial) {
  const { APNS_TEAM_ID: team, APNS_KEY_ID: kid, APNS_PRIVATE_KEY: pem } = env
  if (!team || !kid || !pem) {
    return
  }
  const key = createPrivateKey(pem.replaceAll('\\n', '\n'))
  if (key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    return
  }
  let jwt = ''
  let issued = 0
  return (topic: string, token: string, id: string) => new Promise<Delivery>((resolve) => {
    const now = Math.floor(Date.now() / 1000)
    if (!jwt || now - issued >= 2700) {
      const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
      const input = encode({ alg: 'ES256', kid }) + '.' + encode({ iss: team, iat: now })
      jwt = input + '.' + sign('sha256', Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')
      issued = now
    }
    const client = dial(env.APNS_SANDBOX === 'true' ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com')
    let timer: ReturnType<typeof setTimeout>
    const finish = (state: Delivery) => {
      clearTimeout(timer)
      resolve(state)
      client.destroy()
    }
    timer = setTimeout(finish, 10000, 'retry')
    client.on('error', () => finish('retry'))
    const stream = client.request({
      ':method': 'POST',
      ':path': '/3/device/' + token,
      'authorization': 'bearer ' + jwt,
      'apns-topic': topic,
      'apns-push-type': 'alert',
      'apns-collapse-id': id,
      'apns-expiration': String(now + 3600),
    })
    let status = 0
    let body = ''
    stream.on('response', (headers) => {
      status = Number(headers[':status'])
    })
    stream.on('data', (chunk) => {
      body += chunk
    })
    stream.on('error', () => finish('retry'))
    stream.on('end', () => finish(status === 200 ? 'sent' : status === 410 || (status === 400 && body.includes('BadDeviceToken')) ? 'expired' : 'retry'))
    stream.end(JSON.stringify({ aps: { alert: { title: '方舟', body: '你有一条新通知' } }, arkInbox: id }))
  })
}

export function pushTransport(env = process.env, dial: Dial = connect): Transport {
  const { VAPID_PUBLIC_KEY: publicKey = '', VAPID_PRIVATE_KEY: privateKey = '', VAPID_SUBJECT: subject = '' } = env
  let web = ''
  let apns: ReturnType<typeof apple>
  try {
    const curve = createECDH('prime256v1')
    curve.setPrivateKey(Buffer.from(privateKey, 'base64url'))
    if (curve.getPublicKey().toString('base64url') === publicKey && /^(?:mailto:|https:\/\/).+/.test(subject)) {
      web = publicKey
    }
  } catch { /* An incomplete provider must not disable the inbox. */ }
  try {
    apns = apple(env, dial)
  } catch { /* Invalid signing material disables APNs only. */ }
  const topics = { ios: env.APNS_IOS_TOPIC, mac: env.APNS_MAC_TOPIC }
  return {
    config: { web, ios: !!(apns && topics.ios), mac: !!(apns && topics.mac) },
    async send(channel, address, id) {
      if (channel !== 'web') {
        const topic = topics[channel]
        return apns && topic && 'token' in address ? apns(topic, address.token, id) : 'retry'
      }
      if (!web || !('endpoint' in address)) {
        return 'retry'
      }
      try {
        await sendNotification(address, JSON.stringify({ arkInbox: id }), {
          TTL: 3600,
          timeout: 10000,
          topic: id.replaceAll('-', ''),
          vapidDetails: { publicKey, privateKey, subject },
        })
        return 'sent'
      } catch (error) {
        const status = (error as { statusCode?: number }).statusCode
        return status === 404 || status === 410 ? 'expired' : status === 400 || status === 413 ? 'invalid' : 'retry'
      }
    },
  }
}
