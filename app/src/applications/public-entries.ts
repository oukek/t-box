import { momentsPublicEntry } from '@t-box/moments-web/public-entry'
/** Trusted build-time registrations, never runtime-supplied permissions. */
export const publicEntries = [momentsPublicEntry]
export function applicationFramePolicy(appId: string) {
  return ['clipboard-write', ...(publicEntries.find((entry) => entry.appId === appId)?.frameFeatures || [])].join('; ')
}
