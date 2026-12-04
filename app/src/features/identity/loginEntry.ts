import { Capacitor } from '@capacitor/core'
import { clientKind } from '../../core/clientKind'
import { availableLogin, preferredLogin } from './loginPreference'
import { phoneLogin, refreshPhoneLogin, showPhoneLogin } from './phoneLogin'
import { refreshWechatAvailability, wechatAvailability } from './wechatAvailability'
import { inWechat, showWechatLogin } from './wechatLogin'

export const phoneFirst = preferredLogin({ nativePlatform: Capacitor.isNativePlatform() ? Capacitor.getPlatform() : undefined, pwa: clientKind() === 'pwa', wechat: inWechat }) === 'phone'
export async function showDefaultLogin() {
  await Promise.all([refreshPhoneLogin(), refreshWechatAvailability()])
  const method = availableLogin(phoneFirst ? 'phone' : 'wechat', { phone: phoneLogin.enabled, wechat: wechatAvailability.enabled })
  if (method === 'phone') {
    return showPhoneLogin()
  }
  if (method === 'wechat') {
    return showWechatLogin()
  }
  // A neutral empty state offers a fresh availability check, without a broken provider form.
  phoneLogin.open = true
}
