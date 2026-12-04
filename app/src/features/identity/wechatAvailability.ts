import { reactive } from 'vue'
import { request } from '../../core/network'

export const wechatAvailability = reactive({ enabled: false, checked: false })
let pending: Promise<void> | undefined
export function refreshWechatAvailability() {
  pending ??= request<{ data: { enabled: boolean } }>('/auth/wechat/configuration')
    .then(({ data }) => {
      wechatAvailability.enabled = data.enabled === true
    })
    .catch(() => {
      wechatAvailability.enabled = false
    })
    .finally(() => {
      wechatAvailability.checked = true
      pending = undefined
    })
  return pending
}
