import type { ApplicationContext, MarketEntry } from '@t-box/app-contracts'

/** A bundled fallback must never reopen an uninstalled account's database. */
export function databaseAllowed(entry: MarketEntry | undefined, context: Pick<ApplicationContext, 'appId' | 'subject' | 'generation' | 'releaseId'>, signedIn: boolean, baseline: boolean, cached = false) {
  const install = entry?.installation
  const release = entry?.installedRelease ?? entry?.release
  if (!entry?.localBinding?.storage || entry.localBinding.subject !== context.subject ||
    install?.status !== 'active' || install.appId !== context.appId || install.releaseId !== context.releaseId ||
    install.generation !== context.generation || release?.releaseId !== context.releaseId ||
    release.appId !== context.appId || !release.permissions.includes('storage')) {
    return false
  }
  return entry.localOnly ? baseline && !signedIn : !baseline && signedIn && (cached || install.grants.includes('storage'))
}
