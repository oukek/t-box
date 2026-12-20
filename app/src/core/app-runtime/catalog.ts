import type { ApplicationMarketSettings, LifecycleAction, MarketEntry } from '@t-box/app-contracts'
import type { DeepReadonly } from 'vue'
import { SdkErrorCode } from '@t-box/app-sdk'
import { watch } from 'vue'
import {
  applicationModules,
  syncCatalogModules,
} from '../../applications/registry'
import { ErrorCode } from '../../error-codes'
import { request } from '../network'
import { identity } from '../session'
import { appCatalog, policyKey } from './catalogState'
import { localApplications, mergeLocalEntries, refreshLocalApplications } from './localApplications'
import { readLocalCatalog, saveLocalCatalog } from './localLaunch'
import { clearApplicationBindings } from './resourceBindings'
import { prefetchReleases, prepareRelease } from './resources'

export { appCatalog } from './catalogState'
let generation = 0
let catalogUser: string | undefined
// A fresh profile can open a document link before its first market response.
// The provisional bundled entry cannot access a signed-in database. Join only
// that in-flight lookup. Guests, cached installations and offline starts stay local.
export async function settleInitialInstallation(appId: string) {
  const user = identity.user?.id
  const token = identity.token
  const provisional = () => {
    const entry = appCatalog.entries.find((item) => item.release.appId === appId)
    return !entry || entry.localOnly === true
  }
  if (!user || !navigator.onLine || !appCatalog.loading || appCatalog.verifiedAccount === user || !provisional()) {
    return
  }
  const sameSession = () => identity.user?.id === user && identity.token === token
  await new Promise<void>((resolve) => {
    const timer = setTimeout(finish, 2500)
    const stop = watch(() => !sameSession() || !appCatalog.loading || !provisional(), finish)
    window.addEventListener('offline', finish, { once: true })
    function finish() {
      clearTimeout(timer)
      window.removeEventListener('offline', finish)
      stop()
      resolve()
    }
  })
  if (!sameSession()) {
    throw SdkErrorCode.SESSION_CHANGED()
  }
}

export async function refreshCatalog(options: { silent?: boolean } = {}) {
  void refreshLocalApplications()
  const epoch = ++generation
  void request<{ data: ApplicationMarketSettings }>('/app-market/settings').then(({ data }) => {
    if (epoch !== generation) {
      return
    }
    const changed = appCatalog.marketHidden !== data.hidden
    appCatalog.marketHidden = data.hidden
    appCatalog.assistantHiddenIos = data.assistantHiddenIos === true
    appCatalog.assistantHiddenWeb = data.assistantHiddenWeb === true
    if (changed) {
      appCatalog.revision++
      window.dispatchEvent(new Event('tbox:applications-changed'))
    }
    localStorage.setItem(policyKey, JSON.stringify(data))
  }).catch(() => {}).finally(() => {
    if (epoch === generation) {
      appCatalog.assistantPolicyReady = true
    }
  })
  const user = identity.user?.id
  const token = identity.token
  if (!user || catalogUser !== user) {
    appCatalog.verifiedAccount = undefined
    catalogUser = user
    appCatalog.entries = mergeLocalEntries(user ? readLocalCatalog(user) : [], user)
    syncCatalogModules(appCatalog.entries)
    appCatalog.error = ''
    appCatalog.stale = !!user && !!appCatalog.entries.length
    appCatalog.revision++
  }
  if (!user) {
    appCatalog.loading = false
    prefetchReleases(localApplications.releases)
    return
  }
  if (!options.silent) {
    appCatalog.loading = true
    appCatalog.error = ''
  }
  try {
    const result = await request<{ data: MarketEntry[] }>('/app-market')
    if (epoch === generation && identity.user?.id === user && identity.token === token) {
      const entries = mergeLocalEntries(result.data, user)
      appCatalog.stale = false
      if (JSON.stringify(appCatalog.entries) !== JSON.stringify(entries)) {
        const previous = [...applicationModules]
        syncCatalogModules(entries)
        appCatalog.entries = entries
        for (const module of previous) {
          if (!isInstalled(module.manifest.id)) {
            clearApplicationBindings(module.manifest.id)
          }
        }
        appCatalog.revision++
        window.dispatchEvent(new Event('tbox:applications-changed'))
      }
      appCatalog.error = ''
      appCatalog.verifiedAccount = user
      saveLocalCatalog(user, result.data)
      prefetchReleases([...localApplications.releases, ...result.data.filter((entry) => entry.installation?.status === 'active').flatMap((entry) => [entry.installedRelease ?? entry.release, ...(entry.installation?.releaseId !== entry.release.releaseId ? [entry.release] : [])])])
    }
  } catch (e) {
    if (epoch === generation) {
      appCatalog.stale = true
      if (!options.silent || !appCatalog.entries.length) {
        appCatalog.error = e instanceof Error ? e.message : '应用市场读取失败'
      }
    }
  } finally {
    if (epoch === generation) {
      appCatalog.loading = false
    }
  }
}
export function isInstalled(appId: string) {
  return localApplications.releases.some((release) => release.appId === appId) || appCatalog.entries.some(
    (e) => e.release.appId === appId && e.installation?.status === 'active',
  )
}
/** A failed install still needs its recovery UI. A stale snapshot cannot confirm removal. */
export function onApplicationsRemoved(callback: (ids: ReadonlySet<string>) => void) {
  return watch(() => appCatalog.entries, (entries, previous) => {
    if (appCatalog.stale || !identity.user) {
      return
    }
    const retained = new Set(localApplications.releases.map((release) => release.appId))
    for (const entry of entries) {
      if (entry.installation && entry.installation.status !== 'revoked') {
        retained.add(entry.release.appId)
      }
    }
    const removed = new Set(previous
      .filter((entry) => entry.installation?.status === 'active' && !retained.has(entry.release.appId))
      .map((entry) => entry.release.appId))
    if (removed.size) {
      callback(removed)
    }
  })
}

export async function repairInstallation(appId: string) {
  if (!navigator.onLine) {
    throw SdkErrorCode.NETWORK_REQUIRED()
  }
  await request(`/app-market/${encodeURIComponent(appId)}/repair`, { method: 'POST', body: '{}' })
  await refreshCatalog()
  window.dispatchEvent(new Event('tbox:applications-changed'))
}
export async function changeInstallation(
  entry: DeepReadonly<MarketEntry>,
  action: LifecycleAction,
  key = crypto.randomUUID(),
) {
  if (!navigator.onLine) {
    throw SdkErrorCode.NETWORK_REQUIRED()
  }
  if (action === 'install' && appCatalog.marketHidden) {
    throw SdkErrorCode.MARKET_HIDDEN()
  }
  const user = identity.user?.id
  const token = identity.token
  // Prepare the target before activating its backend version. A failed download leaves the installed version usable.
  if (action !== 'uninstall') {
    await prepareRelease(entry.release, true)
  }
  if (!user || identity.user?.id !== user || identity.token !== token) {
    throw ErrorCode.INTERNAL_APPLICATION_AUTHORIZATION_EXPIRED()
  }
  const result = await request<{
    data: { id: string, status: string, error: string | null }
  }>(`/app-market/${entry.release.appId}/operations`, {
    method: 'POST',
    headers: { 'Idempotency-Key': key },
    body: JSON.stringify({
      action,
      releaseId: entry.release.releaseId,
      hostVersion: applicationModules.find(
        (m) => m.manifest.id === entry.release.appId,
      )?.manifest.version,
      grants: action === 'uninstall' ? [] : entry.release.permissions,
    }),
  })
  await refreshCatalog()
  window.dispatchEvent(new Event('tbox:applications-changed'))
  if (result.data.status === 'failed') {
    throw ErrorCode.INTERNAL_APPLICATION_EXECUTION_FAILED(result.data.error ?? '应用操作失败，请重试')
  }
  return result.data
}
