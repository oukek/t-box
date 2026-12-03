import { reactive } from 'vue'
import { request } from '../../core/network'
import { closeWechatLogin } from './wechatLogin'

export const phoneLogin = reactive({ open: false, enabled: false })
export async function refreshPhoneLogin() {
  try {
    phoneLogin.enabled = (await request<{ data: { enabled: boolean } }>('/auth/phone/configuration')).data.enabled
  } catch {
    phoneLogin.enabled = false
  }
  if (!phoneLogin.enabled) {
    phoneLogin.open = false
  }
}
export async function showPhoneLogin() {
  await refreshPhoneLogin()
  if (!phoneLogin.enabled) {
    return
  }
  closeWechatLogin()
  phoneLogin.open = true
}
