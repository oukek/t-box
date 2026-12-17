import { computed } from 'vue'
import { applicationModules, desktopRegistration } from '../../applications/registry'
import { appCatalog, isInstalled } from './catalog'
import { hostShellCompatible } from './compatibility'

export function applicationPlatform() {
  const platform = window.Capacitor?.getPlatform?.()
  return platform === 'ios' || platform === 'android' ? platform : 'web'
}

export function hostCompatible(appId: string) {
  const entry = appCatalog.entries.find((item) => item.release.appId === appId)
  const target = applicationModules.find((module) => module.manifest.id === appId)
  return hostShellCompatible(entry, target)
}

/** Discovery is independent of installation and the right to maintain installed apps. */
export function isDiscoverable(appId: string) {
  return appId !== desktopRegistration.market || !appCatalog.marketHidden
}

export function canOpenMarket(targetId?: string) {
  const market = desktopRegistration.market
  return isInstalled(market) && hostCompatible(market) &&
    (isDiscoverable(market) || (!!targetId && isInstalled(targetId)))
}

export const pinnedApplications = computed(() => desktopRegistration.dock.filter((id) => {
  if (!isDiscoverable(id) || !isInstalled(id)) {
    return false
  }
  const entry = appCatalog.entries.find((item) => item.release.appId === id)
  const release = entry?.installedRelease ?? entry?.release
  return !release || release.platforms.includes(applicationPlatform())
}))
