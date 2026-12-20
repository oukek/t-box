import type { ShellPanelApi, ShellSearchPanel } from '@t-box/app-shell-sdk'
import type { PanelEntry } from './match'
import { createApplicationRequestId } from '@t-box/app-contracts'
import { computed } from 'vue'
import { applicationModules } from '../../applications/registry'
import { appCatalog } from '../app-runtime/catalog'
import { applicationPlatform, hostCompatible, isDiscoverable } from '../app-runtime/entryPoints'
import { applicationStorage } from '../app-runtime/keyValueStore'
import { identity } from '../session'
import { panelApi } from './api'
import { matchPanel } from './match'
import { registeredPanel } from './registry'

export interface PanelSource extends PanelEntry {
  binding?: string
  provider?: ShellSearchPanel
  registration?: ReturnType<typeof registeredPanel>
  api?(signal: AbortSignal, current: () => boolean): ShellPanelApi
  storage?(check: () => void): ReturnType<typeof applicationStorage>
}

// A launcher request targets one exact registration, never just an application name.
export const panelSources = computed<(PanelSource & { panelId: string })[]>((previous) => {
  if (!identity.ready) {
    return []
  }
  const owner = identity.user?.id
  const sources: PanelSource[] = []
  for (const entry of appCatalog.entries) {
    const { installation, localBinding } = entry
    const release = entry.installedRelease ?? entry.release
    const { appId, releaseId } = release
    if (installation?.status !== 'active' || installation.releaseId !== releaseId || installation.appId !== appId ||
      !release.platforms.includes(applicationPlatform()) || !isDiscoverable(appId) || !hostCompatible(appId)) {
      continue
    }
    const module = applicationModules.find((item) => item.manifest.id === appId)
    const provider = module?.searchPanel
    if (!entry.localOnly && !appCatalog.stale && release.permissions.some((grant) => !installation.grants.includes(grant))) {
      continue
    }
    const registration = !provider && localBinding
      ? registeredPanel({ appId, releaseId, generation: installation.generation, subject: localBinding.subject })
      : undefined
    if (!provider && !registration) {
      continue
    }
    const canStore = provider && localBinding?.storage && release.permissions.includes('storage') &&
      (entry.localOnly || appCatalog.stale || installation.grants.includes('storage'))
    const canConnect = provider?.usesApi && owner && appCatalog.verifiedAccount === owner && !appCatalog.stale &&
      !entry.localOnly && !!localBinding?.subject && release.permissions.every((grant) => installation.grants.includes(grant))
    const expected = canConnect ? { releaseId, generation: installation.generation, subject: localBinding.subject } : undefined
    sources.push({
      appId,
      name: release.manifest.name,
      binding: JSON.stringify([owner, releaseId, installation.generation, localBinding?.subject, !!canStore, !!expected]),
      api: expected ? (signal, current) => panelApi(appId, expected, signal, current) : undefined,
      provider,
      registration,
      previewOnSelect: provider?.previewOnSelect ?? registration?.previewOnSelect,
      selectionOnly: provider?.selectionOnly,
      prefix: provider?.prefix,
      pattern: provider?.pattern,
      storage: canStore ? (check) => applicationStorage(appId, owner, localBinding.subject, module?.sdk?.legacyStorageKeys, check) : undefined,
    })
  }
  // Preserve a session's answer and angle when an unrelated badge or registration changes.
  const stable = sources.map((source) => {
    const match = matchPanel(source.name + ' ', sources)
    source.keyword = match && !match.ambiguous && match.source === source ? source.name : source.appId
    return previous?.find((old) => old.appId === source.appId && old.keyword === source.keyword &&
      old.name === source.name && old.binding === source.binding && old.registration === source.registration &&
      old.provider === source.provider) ?? { ...source, panelId: createApplicationRequestId() }
  })
  return previous && previous.length === stable.length && stable.every((source, i) => source === previous[i]) ? previous : stable
})

export function currentPanelSource(source: PanelSource) {
  const current: readonly PanelSource[] = panelSources.value
  return current.includes(source)
}
