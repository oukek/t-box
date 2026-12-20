import type { TransferProgress } from './tasks/transfer'
import { SdkErrorCode } from '@t-box/app-sdk'
import { RequestError } from '@t-box/app-shell-sdk'
import { ErrorCode } from '../error-codes.js'
import { isQuotaFailure, showQuotaAccess } from '../features/billing/quota-access'
import { clientKind } from './clientKind'
import { createRequestId } from './identifiers'
import { isNativeIos } from './platform'
import { identity, setSession } from './session'
import { transfer } from './tasks/transfer'

export { RequestError } from '@t-box/app-shell-sdk'
const configuredBase = import.meta.env.VITE_API_BASE_URL?.trim()
export const apiBase = (configuredBase || '/api/v1').replace(/\/+$/, '')

export const configurationError =
  !import.meta.env.DEV &&
  window.Capacitor?.isNativePlatform?.() &&
  !configuredBase
    ? '应用尚未配置服务地址。请设置 VITE_API_BASE_URL 后重新打包应用。'
    : ''

// A feature can reject its own credential while the account session is still valid.
let checkingSession: { token: string, promise: Promise<void> } | undefined
function verifySession(token: string) {
  if (checkingSession?.token === token) {
    return checkingSession.promise
  }
  const promise = request('/auth/me', { timeoutMs: 4000 }).then(() => {}, () => {}).finally(() => {
    if (checkingSession?.promise === promise) {
      checkingSession = undefined
    }
  })
  checkingSession = { token, promise }
  return promise
}

export async function request<T>(
  path: string,
  options: RequestInit & { progress?: TransferProgress, timeoutMs?: number, canShowQuota?: () => boolean } = {},
): Promise<T> {
  if (!navigator.onLine) {
    throw SdkErrorCode.NETWORK_REQUIRED()
  }
  if (configurationError) {
    throw ErrorCode.INTERNAL_CLIENT_CONFIGURATION_REQUIRED(configurationError)
  }
  const { timeoutMs = 15000, canShowQuota, progress, ...fetchOptions } = options
  const token = identity.token
  const controller = new AbortController()
  const abort = () => controller.abort()
  const externalSignal = options.signal
  if (externalSignal?.aborted) {
    abort()
  } else {
    externalSignal?.addEventListener('abort', abort, { once: true })
  }
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  try {
    const init = {
      ...fetchOptions,
      signal: controller.signal,
      headers: {
        'X-Tbox-Client': isNativeIos() && (path.startsWith('/notifications') || path === '/auth/accounts/unbind' || (path.startsWith('/applications/') && path.endsWith('/invoke'))) ? 'ios' : clientKind(),
        ...(token
          ? { Authorization: `Bearer ${token}` }
          : {}),
        ...(['POST', 'PATCH', 'DELETE'].includes(options.method ?? '')
          ? { 'Idempotency-Key': createRequestId() }
          : {}),
        ...(options.body && !(options.body instanceof Blob)
          ? { 'Content-Type': 'application/json' }
          : {}),
        ...options.headers,
      },
    }
    const url = apiBase + path
    const response = progress ? await transfer(url, init, controller.signal, progress) : await fetch(url, init)
    if (response.status === 204) {
      return undefined as T
    }
    let body: unknown
    try {
      body = await response.json()
    } catch (error) {
      if (controller.signal.aborted) {
        throw error
      }
      throw ErrorCode.INTERNAL_INVALID_SERVER_RESPONSE()
    }
    if (!response.ok) {
      const errorBody = body as {
        error?: {
          message?: string
          code?: string
          details?: Record<string, string>
        }
      }
      if (response.status === 401 && token && identity.token === token) {
        if (path === '/auth/me') {
          setSession(null)
        } else if (!path.startsWith('/auth/')) {
          void verifySession(token)
        }
      }
      if (isNativeIos() && (isQuotaFailure(errorBody.error?.code) || /^(?:AI|BILLING|QUOTA|PAYMENT|BALANCE)_/.test(errorBody.error?.code ?? '') || /\bAI\b|充值|额度不足|购买资源包/i.test(errorBody.error?.message ?? ''))) {
        throw RequestError.fromResponse(response.status, { code: 'SERVICE_UNAVAILABLE', message: '此功能暂时不可用，请稍后再试' })
      }
      if (identity.token === token && !controller.signal.aborted && (canShowQuota?.() ?? true)) {
        showQuotaAccess(errorBody.error?.code)
      }
      throw RequestError.fromResponse(response.status, errorBody.error)
    }
    return body as T
  } catch (error) {
    if (timedOut) {
      throw ErrorCode.INTERNAL_REQUEST_TIMED_OUT()
    }
    if (controller.signal.aborted) {
      throw error
    }
    if (error instanceof TypeError) {
      throw ErrorCode.INTERNAL_SERVER_UNREACHABLE()
    }
    throw error
  } finally {
    clearTimeout(timer)
    externalSignal?.removeEventListener('abort', abort)
  }
}

export function chatWebSocketUrl(path = '/chat/ws'): string {
  if (configurationError) {
    throw ErrorCode.INTERNAL_CLIENT_CONFIGURATION_REQUIRED(configurationError)
  }
  const url = new URL(`${apiBase}${path}`, window.location.href)
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw ErrorCode.INTERNAL_HTTP_HTTPS()
  }
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.href
}
