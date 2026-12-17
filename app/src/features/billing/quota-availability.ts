import type { Wallet } from '@t-box/shared'
import { request, RequestError } from '../../core/network'
import { isNativeIos } from '../../core/platform'
import { identity } from '../../core/session'
import { showQuotaAccess } from './quota-access'

/** Early zero-balance gate; the metered provider still checks the actual request budget. */
export async function assertAiQuota(canShowQuota = () => true) {
  if (isNativeIos()) {
    throw RequestError.fromResponse(403, { code: 'PERMISSION_DENIED', message: '此平台暂不支持该功能' })
  }
  const token = identity.token
  const { data: wallet } = await request<{ data: Wallet }>('/wallet')
  if (identity.token !== token) {
    throw RequestError.fromResponse(409, { code: 'SESSION_CHANGED', message: '登录状态已改变，请重新操作' })
  }
  if (wallet.mode !== 'charge' || Number(wallet.available) > 0) {
    return
  }
  if (canShowQuota()) {
    showQuotaAccess('QUOTA_INSUFFICIENT')
  }
  throw RequestError.fromResponse(402, { code: 'QUOTA_INSUFFICIENT', message: '可用额度不足，请查看我的额度。' })
}
