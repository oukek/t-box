import type { ApplicationSearchResult } from '@t-box/app-contracts'
import type { ApplicationDestination } from '@t-box/shared'
import type { Entry } from './model'
import { applicationSearchQueryLimit } from '@t-box/app-contracts'

interface QuickServices {
  entry(id: string): Entry | undefined
  current(result: ApplicationSearchResult): boolean
  search(term: string, signal: AbortSignal, appId: string): Promise<{ results: ApplicationSearchResult[], partial: boolean }>
  resolve(result: ApplicationSearchResult, signal: AbortSignal): Promise<ApplicationDestination>
  open(destination: ApplicationDestination): Promise<unknown>
  preview(appId: string, input: string): { detail?: string, copy?: string } | undefined
}

// A native selection carries a disposable handle. The route, account and release
// stay in the shell and are revalidated before and after the server lookup.
export function quickQueries(services: QuickServices) {
  let current: { id: string, controller: AbortController, hits: Map<string, ApplicationSearchResult> } | undefined
  function clear() {
    current?.controller.abort()
    current = undefined
  }
  function preview(id: string, term: string) {
    const row = services.entry(id)
    if (row?.appId && row.input && term && term.length <= 1024) {
      return services.preview(row.appId, term) ?? {}
    }
    return {}
  }
  async function search(id: string, term: string) {
    clear()
    const row = services.entry(id)
    if (!row?.input?.search || !row.appId || !term.trim() || term.length > applicationSearchQueryLimit) {
      return { hits: [], partial: false }
    }
    const controller = new AbortController()
    const hits = new Map<string, ApplicationSearchResult>()
    current = { id, controller, hits }
    const data = await services.search(term, controller.signal, row.appId)
    if (controller.signal.aborted || !services.entry(id)?.input?.search) {
      return { hits: [], partial: false }
    }
    const items = data.results.filter((item) => item.appId === row.appId && services.current(item)).map((item) => {
      const handle = crypto.randomUUID()
      hits.set(handle, item)
      return { handle, title: item.title, detail: item.detail ?? '' }
    })
    return { hits: items, partial: data.partial }
  }
  async function open(handle: string) {
    const active = current
    const result = active?.hits.get(handle)
    if (!active || !result || !services.entry(active.id)?.input?.search || !services.current(result)) {
      return false
    }
    active.hits.delete(handle)
    const destination = await services.resolve(result, active.controller.signal)
    if (active !== current || destination.appId !== result.appId || !services.entry(active.id)?.input?.search || !services.current(result)) {
      return false
    }
    await services.open(destination)
    return current === active
  }
  return { clear, preview, search, open }
}
