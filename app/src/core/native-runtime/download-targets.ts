import type { HostDownloadSettings } from '@t-box/app-contracts'

import { browserDevice } from '@t-box/app-sdk'

export type DownloadAudience = 'ios' | 'android' | 'desktop'
export function downloadAudience(device: Pick<Navigator, 'userAgent' | 'platform' | 'maxTouchPoints'>): DownloadAudience {
  return browserDevice(device).audience
}
export function downloadTargets(settings: HostDownloadSettings, audience: DownloadAudience) {
  const targets = [
    { platform: 'ios' as const, label: 'App Store', description: 'iPhone / iPad', url: settings.iosAppStoreUrl },
    { platform: 'android' as const, label: 'Android 版', description: '官方应用下载', url: settings.androidDownloadUrl },
  ]
  return targets.filter((target) => audience === 'desktop' || target.platform === audience)
}
