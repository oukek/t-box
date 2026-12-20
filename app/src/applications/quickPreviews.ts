import type { ApplicationManifest } from '@t-box/app-contracts'
import { applicationModules } from './registry'

// Executable adapters belong to the trusted module. The catalog can only select an installed app.
export function previewFor(appId: string) {
  return applicationModules.find((module) => module.manifest.id === appId)?.quickPreview
}

export function artworkFor(appId: string, date: Date, variant: ApplicationManifest['iconVariant']) {
  return applicationModules.find((module) => module.manifest.id === appId)?.quickArtwork?.(date, variant)
}
