import { SdkErrorCode } from '@t-box/app-sdk'

export function parseOpenWithUrl(value: unknown): string {
  if (typeof value === 'string' && value.length <= 4096 && /^https?:\/\/\S+$/i.test(value)) {
    try {
      const url = new URL(value)
      if (!url.username && !url.password && url.href.length <= 4096) {
        return url.href
      }
    } catch { /* Report malformed URLs as invalid application arguments. */ }
  }
  throw SdkErrorCode.INVALID_ARGUMENTS('请输入有效的 HTTP 或 HTTPS 链接')
}

const preferenceKey = (owner: string | undefined) => `tbox.link-opener.v1.${encodeURIComponent(owner ?? '~guest')}`

export function preferredLinkReceiver(owner?: string) {
  try {
    return localStorage.getItem(preferenceKey(owner)) ?? undefined
  } catch { /* Private browsing may restrict storage. */ }
}

export function savePreferredLinkReceiver(owner: string | undefined, appId?: string) {
  try {
    if (appId) {
      localStorage.setItem(preferenceKey(owner), appId)
    } else {
      localStorage.removeItem(preferenceKey(owner))
    }
  } catch { /* The current choice can still be used without persistence. */ }
}
