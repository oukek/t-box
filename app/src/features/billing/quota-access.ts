import { reactive } from 'vue'
import { isNativeIos } from '../../core/platform'
import { quotaFailureAction } from './quota-policy'

export const quotaAccess = reactive({ open: false })
export function isQuotaFailure(code: unknown) {
  return quotaFailureAction(false, code) !== null
}
export function showQuotaAccess(code: unknown) {
  const action = quotaFailureAction(isNativeIos(), code)
  if (!action) {
    return false
  }
  quotaAccess.open = true
  return true
}
