import type { ApplicationSearchResult } from '@t-box/app-contracts'
import type { ApplicationDestination } from '@t-box/shared'
import { appCatalog } from '../app-runtime/catalog'
import { applicationPlatform, isDiscoverable } from '../app-runtime/entryPoints'
import { getApplication } from '../applications'
import { request } from '../network'

export function currentSearchApplication(result: ApplicationSearchResult) {
  const app = getApplication(result.appId)
  const entry = appCatalog.entries.find((item) => item.release.appId === result.appId)
  const release = entry?.installedRelease ?? entry?.release
  if (app && isDiscoverable(app.id) && entry?.installation?.status === 'active' && entry.installation.generation === result.generation &&
    entry.installation.releaseId === result.releaseId && release?.platforms.includes(applicationPlatform()) && release.permissions.every((grant) => entry.installation?.grants.includes(grant))) {
    return app
  }
}

export async function searchApplications(term: string, signal: AbortSignal, appId?: string) {
  // A distinct route prevents an older host from silently broadcasting a scoped query.
  const target = appId ? '/' + encodeURIComponent(appId) : ''
  const params = new URLSearchParams({ q: term, platform: applicationPlatform() })
  const { data } = await request<{ data: { results: ApplicationSearchResult[], partial: boolean } }>(`/host/search${target}?${params}`, { signal, timeoutMs: 6500 })
  return data
}

export async function resolveSearchResult(result: ApplicationSearchResult, signal: AbortSignal) {
  const { id, releaseId, generation, accountScope, appId } = result
  const { data } = await request<{ data: ApplicationDestination }>('/host/search/open', {
    method: 'POST',
    body: JSON.stringify({ id, releaseId, generation, accountScope, appId, platform: applicationPlatform() }),
    signal,
    timeoutMs: 6500,
  })
  return data
}
