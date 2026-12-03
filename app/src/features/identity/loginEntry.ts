import { Capacitor } from '@capacitor/core'
import { clientKind } from '../../core/clientKind'
import { preferredLogin } from './loginPreference'
import { phoneLogin, refreshPhoneLogin, showPhoneLogin } from './phoneLogin'
import { inWechat, showWechatLogin } from './wechatLogin'

export const phoneFirst = preferredLogin({ nativePlatform: Capacitor.isNativePlatform() ? Capacitor.getPlatform() : undefined, pwa: clientKind() === 'pwa', wechat: inWechat }) === 'phone'
export async function showDefaultLogin() {
  if (phoneFirst) {
    await refreshPhoneLogin()
    if (phoneLogin.enabled) {
      return showPhoneLogin()
    }
  }
  return showWechatLogin()
}
