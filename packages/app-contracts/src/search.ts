export interface ApplicationSearchItem {
  id: string
  title: string
  detail?: string
}

export interface SearchResultBinding {
  appId: string
  releaseId: string
  generation: number
  accountScope: string
  id: string
}

export interface ApplicationSearchResult extends SearchResultBinding, ApplicationSearchItem {}

export const applicationSearchLimit = 8
export const applicationSearchQueryLimit = 100
