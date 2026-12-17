import type { ApplicationSearchItem } from '@t-box/app-contracts'

export interface ApplicationSearchContext {
  userId: string
  subject: string
  releaseId: string
  generation: number
  signal: AbortSignal
}

export interface ApplicationSearchProvider {
  appId: string
  permission: string
  find(query: string, limit: number, context: ApplicationSearchContext): Promise<ApplicationSearchItem[]>
  resolve(id: string, context: ApplicationSearchContext): Promise<Record<string, string> | undefined>
}
