import { browserDevice } from '@t-box/app-sdk'

export function canShareData(browser: Pick<Navigator, 'share' | 'canShare'>, data: ShareData) {
  if (typeof browser.share !== 'function') {
    return false
  }
  try {
    return typeof browser.canShare === 'function' ? browser.canShare(data) : !data.files?.length
  } catch {
    return false
  }
}

export function webDeviceCapabilities(browser: Pick<Navigator, 'userAgent' | 'platform' | 'maxTouchPoints' | 'share' | 'canShare'>) {
  return [
    ...(browserDevice(browser).phone ? ['phone.dial'] : []),
    ...(canShareData(browser, { text: '方舟' }) ? ['share.present'] : []),
  ]
}
