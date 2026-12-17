import type { CapabilityStatus, DeviceCapability, DeviceEnvironment, MarketEntry } from '@t-box/app-contracts'

import { deviceCapabilities } from '@t-box/app-contracts'

// Static shell registrations may supply local capabilities. An explicit release
// permission always requires a live installation grant, even for bundled apps.
export function devicePolicy(entry: MarketEntry | undefined, stale: boolean, bundled: readonly DeviceCapability[], contextGrants: readonly string[] = []) {
  const release = entry?.installedRelease ?? entry?.release
  const permissions = release?.permissions ?? contextGrants
  const declared = deviceCapabilities.filter((key) => bundled.includes(key) || permissions.includes('device.' + key))
  const installed = declared.filter((key) => {
    const permission = 'device.' + key
    if (bundled.includes(key) && !permissions.includes(permission)) {
      return true
    }
    return entry ? !stale && entry.installation?.status === 'active' && entry.installation.grants.includes(permission) : contextGrants.includes(permission)
  })
  return { declared, installed }
}

export function needsForeground(key: string) {
  return ['phone.dial', 'calendar.presentCreate', 'share.present', 'system.openSettings', 'camera', 'photos', 'files'].includes(key)
}

export function capabilityStatus(input: Omit<CapabilityStatus, 'available' | 'requiresForeground' | 'reason' | 'fallback'>): CapabilityStatus {
  const { capability, supported, declared, installationGranted, foreground, authorized, systemPermission } = input
  const requiresForeground = needsForeground(capability) || authorized === false || systemPermission === 'prompt'
  const blocked = (reason: CapabilityStatus['reason'], fallback?: CapabilityStatus['fallback']): CapabilityStatus =>
    ({ ...input, requiresForeground, available: false, reason, fallback })
  if (!declared) {
    return blocked('undeclared')
  }
  if (!installationGranted) {
    return blocked('installation')
  }
  if (!supported) {
    return blocked('unsupported', capability === 'photos' || capability === 'camera' ? 'files' : 'in-app')
  }
  if (!foreground && requiresForeground) {
    return blocked('background', 'activate')
  }
  if (authorized === false) {
    return blocked('consent', 'request')
  }
  if (systemPermission === 'denied' || systemPermission === 'restricted') {
    return blocked('system', 'settings')
  }
  return { ...input, requiresForeground, available: true }
}

export function offersDownload(platform: DeviceEnvironment['platform'], capability: DeviceCapability) {
  return platform === 'web' && capability.startsWith('calendar.')
}
