import type { CapabilityStatus, HostCapability } from '@t-box/app-contracts'
import type { AppTransport, RequestOptions } from './index.js'

export function createPermissions(call: AppTransport['call']) {
  const listeners = new Set<() => void>()
  let supported: boolean | undefined
  const access = (action: 'get' | 'request' | 'revoke' | 'settings') =>
    async (capability: HostCapability, options?: RequestOptions): Promise<CapabilityStatus> => {
      if (supported === false) {
        return { capability, supported: false, declared: false, installationGranted: false, authorized: null, foreground: false, requiresForeground: true, available: false, reason: 'old-host', fallback: 'update' }
      }
      return call('device.access', { action, capability }, { timeoutMs: 120000, ...options })
    }
  return {
    capabilities: { get: access('get') },
    permissions: {
      request: access('request'),
      revoke: access('revoke'),
      openSettings: access('settings'),
      onChange(listener: () => void) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    },
    bind(value: boolean) {
      supported = value
    },
    notify(report: (fn: () => void) => void) {
      for (const listener of listeners) {
        report(listener)
      }
    },
    clear() {
      supported = undefined
      listeners.clear()
    },
  }
}
