import type { AccountBindingPreview, AccountSelection, UserSession } from '@t-box/shared'
import { registerPlugin } from '@capacitor/core'
import { ref } from 'vue'
import { clientKind } from '../../core/clientKind'
import { request } from '../../core/network'
import { isNativeIos } from '../../core/platform'
import { ErrorCode } from '../../error-codes'

interface Approval { state?: string, code?: string, cancelled?: boolean }
interface Challenge { proof: string, state: string, nonce: string, url?: string }
const native = registerPlugin<{ authorize: (options: { state: string, nonce: string }) => Promise<Approval> }>('ArkAppleLogin')
const platform = () => isNativeIos() ? 'ios' : clientKind() === 'mac' ? 'mac' : 'web'
export const appleEnabled = ref(false)
export const appleBusy = ref(false)
let pending: Promise<void> | undefined

export function refreshAppleLogin() {
  pending ??= request<{ data: Record<string, boolean> }>('/auth/apple/configuration')
    .then(({ data }) => {
      appleEnabled.value = data[platform()] === true
    })
    .catch(() => {
      appleEnabled.value = false
    })
    .finally(() => {
      pending = undefined
    })
  return pending
}

function popupResult(popup: Window, challenge: Challenge, signal: AbortSignal) {
  return new Promise<Approval>((resolve) => {
    const channel = new BroadcastChannel('ark-apple-' + challenge.state)
    const expiry = Date.now() + 300000
    const timer = setInterval(() => {
      if (signal.aborted || Date.now() >= expiry || (popup.closed && document.hasFocus())) {
        finish({ cancelled: true })
      }
    }, 750)
    function finish(result: Approval) {
      clearInterval(timer)
      channel.close()
      resolve(result)
    }
    channel.onmessage = ({ data }) => {
      if (data?.state === challenge.state) {
        finish(data)
      }
    }
    popup.location.replace(challenge.url!)
  })
}

async function authorize(challenge: Challenge, popup: Window | null, signal: AbortSignal): Promise<Approval> {
  const { nonce, state, url } = challenge
  if (isNativeIos()) {
    return native.authorize({ nonce, state })
  }
  if (!url || new URL(url).origin !== 'https://appleid.apple.com') {
    throw ErrorCode.INTERNAL_APPLE_LOGIN_UNAVAILABLE()
  }
  if (popup) {
    return popupResult(popup, challenge, signal)
  }
  const { invoke } = await import('@tauri-apps/api/core')
  const reply = await invoke<string>('apple_login', { key: window.__TBOX_DESKTOP_KEY__, url })
  if (reply === 'cancel') {
    return { cancelled: true }
  }
  if (!reply.startsWith('arkapple://login?')) {
    throw ErrorCode.INTERNAL_APPLE_LOGIN_UNAVAILABLE('无法打开 Apple 授权页，请更新 Mac 客户端')
  }
  const params = new URL(reply).searchParams
  return { state: params.get('state') ?? '', code: params.get('code') ?? '', cancelled: params.get('cancelled') === 'true' }
}

async function authorizeApple<T>(signal: AbortSignal, path: '/auth/apple' | '/auth/apple/bind') {
  const target = platform()
  const popup = target === 'web' ? window.open('about:blank', '_blank', 'popup,width=520,height=700') : null
  if (target === 'web' && !popup) {
    throw ErrorCode.INTERNAL_LOGIN_POPUP_BLOCKED()
  }
  try {
    const { data } = await request<{ data: Challenge }>(path + '/start', { method: 'POST', body: JSON.stringify({ platform: target }), signal })
    signal.throwIfAborted()
    const approval = await authorize(data, popup, signal)
    if (approval.cancelled || signal.aborted) {
      return
    }
    if (approval.state !== data.state || !approval.code) {
      throw ErrorCode.INTERNAL_APPLE_AUTHORIZATION_INCOMPLETE()
    }
    const result = await request<{ data: T }>(path + '/exchange', {
      method: 'POST',
      body: JSON.stringify({ platform: target, state: data.state, proof: data.proof, code: approval.code }),
      signal,
      timeoutMs: 20000,
    })
    return result.data
  } finally {
    popup?.close()
  }
}

export function appleLogin(signal: AbortSignal) {
  return authorizeApple<UserSession | { selection: AccountSelection }>(signal, '/auth/apple')
}

export async function bindApple(signal: AbortSignal) {
  const result = await authorizeApple<{ binding: AccountBindingPreview }>(signal, '/auth/apple/bind')
  return result?.binding
}

export async function appleLoginAvailable() {
  await refreshAppleLogin()
  return appleEnabled.value
}
