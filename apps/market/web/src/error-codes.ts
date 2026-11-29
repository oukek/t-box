import {
  defineInternalErrors,
} from '@t-box/errors'

const internalErrors = defineInternalErrors('APPS_MARKET_WEB', {
  INTERNAL_UPDATE_FAILED: '更新失败，请重试',
  INTERNAL_INVALID_MARKET_NAVIGATION: '应用市场导航参数无效',
})

export const ErrorCode = Object.freeze({ ...internalErrors })
