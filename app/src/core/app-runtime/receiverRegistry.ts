import type { ApplicationReceivers, AppRelease, MarketEntry, SharedAction } from '@t-box/app-contracts'
import { matchesFileReceiverType, receiversGranted, validReceivers } from '@t-box/app-contracts'
import { SdkErrorCode } from '@t-box/app-sdk'
import { shallowReactive } from 'vue'

interface Registration {
  appId: string
  releaseId: string
  generation: number
  windowKey: string
  registrationId: string
  receivers: ApplicationReceivers
}

const windows = shallowReactive(new Map<string, Registration>())

export function createReceiverScope(appId: string, windowKey: string, invalidate: (registration: Registration) => void) {
  let current: Registration | undefined
  function clear() {
    if (current && windows.get(windowKey) === current) {
      windows.delete(windowKey)
      invalidate(current)
    }
    current = undefined
  }
  function request(method: string, args: Record<string, unknown>, entry?: MarketEntry) {
    const { registrationId, receivers } = args
    if (typeof registrationId !== 'string' || !/^[\w-]{1,64}$/.test(registrationId)) {
      throw SdkErrorCode.INVALID_ARGUMENTS()
    }
    if (method === 'cooperation.unregister') {
      if (current?.registrationId === registrationId) {
        clear()
      }
      return
    }
    if (method !== 'cooperation.register' || Object.keys(args).length !== 2 || !validReceivers(receivers)) {
      throw SdkErrorCode.INVALID_ARGUMENTS()
    }
    const release = entry?.installedRelease ?? entry?.release
    const installation = entry?.installation
    if (!release || entry?.localOnly || installation?.status !== 'active' || installation.appId !== appId ||
      release.appId !== appId || installation.releaseId !== release.releaseId ||
      !receiversGranted(receivers, release.permissions.filter((permission) => installation.grants.includes(permission)))) {
      throw SdkErrorCode.CAPABILITY_UNAVAILABLE('应用未获准接收此类内容', 403)
    }
    clear()
    current = { appId, windowKey, registrationId, receivers: structuredClone(receivers), releaseId: release.releaseId, generation: installation.generation }
    windows.set(windowKey, current)
  }
  return { request, clear }
}

interface Content {
  files: File[]
  url?: string
  action?: SharedAction
  windowKey?: string
}

function accepts(rules: ApplicationReceivers, share: Content) {
  if (share.url) {
    const hosts = rules.linkHosts
    if (!hosts || (!hosts.includes('*') && !hosts.includes(new URL(share.url).hostname))) {
      return false
    }
  }
  return (!share.action || rules.actions?.includes(share.action.id)) &&
    share.files.every((file) => rules.fileTypes && matchesFileReceiverType(rules.fileTypes, file))
}

// A runtime registration can narrow, never widen, the installed release's declaration.
export function matchReceiver(release: AppRelease, generation: number, share: Content) {
  const declared = release.receivers
  if (declared && declared !== 'runtime' && !accepts(declared, share)) {
    return
  }
  const registered = [...windows.values()].filter((row) => row.appId === release.appId && row.releaseId === release.releaseId && row.generation === generation)
  if (!registered.length) {
    if (declared === 'runtime' || (!declared && share.action)) {
      return
    }
    return {}
  }
  const candidate = registered.find((row) => (!share.windowKey || row.windowKey === share.windowKey) && accepts(row.receivers, share))
  if (candidate) {
    return { registration: candidate, windowKey: candidate.windowKey }
  }
}
