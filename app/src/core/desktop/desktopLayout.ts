import type { DesktopDevice } from '@t-box/shared'
import { browserDevice } from '@t-box/app-sdk'

export function desktopLayout(
  navigator: Pick<Navigator, 'userAgent' | 'platform' | 'maxTouchPoints'>,
  viewport: { width: number, height: number, landscape?: boolean },
  nativeDesktop = false,
): DesktopDevice {
  const device = browserDevice(navigator)
  if (nativeDesktop || device.audience === 'desktop') {
    return 'pc'
  }
  const landscape = viewport.landscape ?? viewport.width > viewport.height
  return device.ipad && landscape && viewport.width >= 800 ? 'pc' : 'mobile'
}
