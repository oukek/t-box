import type { ResourceRef } from '@t-box/app-contracts'

export interface Resource {
  id: string
  name: string
  mimeType: string
  size: number
  source: 'uploaded' | 'generated'
  createdAt: string
  /** Object key relative to its storage root; never a provider, CDN or signed URL. */
  path?: string
}
export interface ConversationSummary {
  id: string
  title: string
  updatedAt: string
  messageCount: number
  protectedResources: ResourceRef[]
  unavailable: boolean
}

/** Only the host sees the tree. Receivers get a single File via the share channel. */
export interface DriveItem {
  id: string
  name: string
  parent: string | null
  favorite: boolean
  recent: number
  trashed: boolean
  file?: Resource
}
