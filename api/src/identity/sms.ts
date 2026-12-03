import { createHash, createHmac, randomUUID } from 'node:crypto'
import { ErrorCode } from '../error-codes.js'

export interface SmsConfiguration {
  accessKeyId: string
  accessKeySecret: string
  signName: string
  templateCode: string
  codeParameter: string
  dailyLimit: number
}
export function smsConfiguration(env = process.env): SmsConfiguration | undefined {
  if (env.SMS_ENABLED !== 'true') {
    return undefined
  }
  const config = {
    accessKeyId: env.SMS_ACCESS_KEY_ID || '',
    accessKeySecret: env.SMS_ACCESS_KEY_SECRET || '',
    signName: env.SMS_SIGN_NAME || '',
    templateCode: env.SMS_TEMPLATE_CODE || '',
    codeParameter: env.SMS_CODE_PARAMETER || 'code',
    dailyLimit: Number(env.SMS_DAILY_LIMIT || 100),
  }
  if (!config.accessKeyId || !config.accessKeySecret || !config.signName || !/^SMS_\d+$/.test(config.templateCode) || !/^[a-z]\w{0,31}$/i.test(config.codeParameter) || !Number.isSafeInteger(config.dailyLimit) || config.dailyLimit < 1) {
    throw ErrorCode.SMS_DISABLED()
  }
  return config
}
const sha = (value: string) => createHash('sha256').update(value).digest('hex')

/** Alibaba Cloud OpenAPI V3 signing. Fixed HTTPS endpoint; never retry this billable API. */
export async function sendSms(config: SmsConfiguration, phone: string, code: string, transport: typeof fetch = fetch) {
  const body = new URLSearchParams({ PhoneNumbers: phone, SignName: config.signName, TemplateCode: config.templateCode, TemplateParam: JSON.stringify({ [config.codeParameter]: code }) }).toString()
  const headers: Record<string, string> = {
    'content-type': 'application/x-www-form-urlencoded',
    'host': 'dysmsapi.aliyuncs.com',
    'x-acs-action': 'SendSms',
    'x-acs-content-sha256': sha(body),
    'x-acs-date': new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    'x-acs-signature-nonce': randomUUID(),
    'x-acs-version': '2017-05-25',
  }
  const names = Object.keys(headers).sort()
  const signed = names.join(';')
  const canonical = ['POST', '/', '', names.map((name) => `${name}:${headers[name]}\n`).join(''), signed, sha(body)].join('\n')
  const signature = createHmac('sha256', config.accessKeySecret).update(`ACS3-HMAC-SHA256\n${sha(canonical)}`).digest('hex')
  headers.Authorization = `ACS3-HMAC-SHA256 Credential=${config.accessKeyId},SignedHeaders=${signed},Signature=${signature}`
  try {
    const response = await transport('https://dysmsapi.aliyuncs.com/', { method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(10000) })
    const result = await response.json() as { Code?: unknown }
    if (!response.ok || result?.Code !== 'OK') {
      throw ErrorCode.SMS_SEND_FAILED()
    }
  } catch {
    // Provider responses can contain the phone number or signed request; never expose them.
    throw ErrorCode.SMS_SEND_FAILED()
  }
}
