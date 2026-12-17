import { momentsPublicEntry } from '@t-box/moments-web/public-entry'
/** Trusted build-time registrations, never runtime-supplied permissions. */
export const publicEntries = [momentsPublicEntry]
export function applicationFramePolicy(appId: string) {
  return ['clipboard-write', ...(publicEntries.find((entry) => entry.appId === appId)?.frameFeatures || [])].join('; ')
}

/** Match the HTTPS media exception on the public artifact server. */
export function allowsExternalMedia(appId: string) {
  return appId === 'shop-tools'
}
