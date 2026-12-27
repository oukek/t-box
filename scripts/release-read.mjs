import { setTimeout as delay } from 'node:timers/promises'

const transientCodes = new Set(['UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET', 'EAI_AGAIN', 'ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'TimeoutError', 'AbortError'])
const publicReadCodes = new Set([...transientCodes, 'ENOTFOUND', 'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_HAS_EXPIRED', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'DEPTH_ZERO_SELF_SIGNED_CERT'])

export function isTransientReadCode(code) {
  return transientCodes.has(code)
}

export function retryableStatus(status) {
  return [408, 429, 500, 502, 503, 504].includes(status)
}

// Only emit known codes. Raw errors can contain credentials and signed URLs.
export function readErrorCode(error) {
  return [error?.cause?.code, error?.code, error?.cause?.name, error?.name].find((value) => publicReadCodes.has(value)) || 'NetworkError'
}

export class ReleaseReadError extends Error {
  constructor(message, code) {
    super(message)
    this.code = code
  }
}

async function readBytes(response, limit, source) {
  const chunks = []
  let size = 0
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength
    if (size > limit) {
      throw new ReleaseReadError(source + ' 超过资源大小限制')
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size)
}

// Retry just the interrupted GET, including its body. Writes, integrity checks
// and parsing stay outside the loop. Each attempt gets its own timeout.
export async function readRelease(url, {
  label,
  headers,
  limit = Infinity,
  timeout = 30_000,
  request = fetch,
  pause = delay,
  warn = console.warn,
}) {
  const source = label + ' (' + new URL(url).hostname + ')'
  for (let attempt = 1; ; attempt++) {
    let detail
    let retryable
    try {
      const response = await request(url, { method: 'GET', headers, redirect: 'error', signal: AbortSignal.timeout(timeout) })
      if (response.ok) {
        return await readBytes(response, limit, source)
      }
      await response.body?.cancel().catch(() => {})
      detail = 'HTTP ' + response.status
      retryable = retryableStatus(response.status)
    } catch (error) {
      if (error instanceof ReleaseReadError) {
        throw error
      }
      detail = readErrorCode(error)
      retryable = isTransientReadCode(detail) || (error instanceof TypeError && error.message === 'fetch failed' && !error.cause)
    }
    if (!retryable || attempt === 4) {
      throw new ReleaseReadError(source + ' 读取失败（' + detail + '，共 ' + attempt + ' 次）', detail)
    }
    const seconds = 2 ** (attempt - 1)
    warn(source + ' 读取中断（' + detail + '），' + seconds + ' 秒后重试 ' + attempt + '/3')
    await pause(seconds * 1000)
  }
}

export async function readReleaseJson(url, options) {
  const bytes = await readRelease(url, options)
  try {
    return JSON.parse(bytes.toString('utf8'))
  } catch {
    throw new ReleaseReadError(options.label + ' 返回的 JSON 格式无效')
  }
}
