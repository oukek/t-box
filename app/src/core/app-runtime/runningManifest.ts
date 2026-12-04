import type { ApplicationManifest, AppRelease, MarketEntry } from '@t-box/app-contracts'
import { shallowReactive } from 'vue'

/** A snapshot of the release loaded by the frame, unaffected by later catalog updates. */
export const runningManifests = shallowReactive(new Map<string, ApplicationManifest>())
export function manifestForRuntime(appId: string, releaseId: string, entries: readonly MarketEntry[], local: readonly AppRelease[]) {
  const entry = entries.find((row) => row.release.appId === appId)
  const release = [entry?.installedRelease, entry?.release, ...local].find((row) => row?.appId === appId && row.releaseId === releaseId)
  return release ? { ...release.manifest } : undefined
}
