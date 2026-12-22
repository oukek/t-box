import { createIslandPanels, islandCatalog } from '../../../../app/src/core/desktop/quick/islandPanels'
import { sources } from './providers.mts'

const page = window as unknown as {
  webkit: { messageHandlers: { arkQuick: { postMessage: (input: unknown) => Promise<unknown> } } }
  setup: (scope: string, limit?: number) => Promise<unknown>
  __arkQuery: (owner: string, method: string, id: string, term: string) => Promise<unknown>
  __arkQuick: (owner: string, id: string) => void
  command?: string
  action?: { id: string, term: string }
  lastError?: string
  opened?: unknown
}
const call = (message: object) => page.webkit.messageHandlers.arkQuick.postMessage(message)
let scope = ''
let enabled = sources
const host = createIslandPanels({
  sources: () => enabled,
  async open(appId, params) { page.opened = { appId, params } },
  refresh(slot) {
    void call({ method: 'refreshPanel', surface: 'island', slot, scope })
  },
})
page.setup = async (next, limit) => {
  if (scope !== next) {
    host.clear()
  }
  scope = next
  enabled = limit === undefined ? sources : sources.slice(0, limit)
  host.prune()
  const rows = limit === undefined ? [{ id: 'action:fiction:draw', title: '随手画', detail: '', shortcut: '', pinned: false }] : []
  return call({ method: 'sync', scope, owner: `fixture:${scope}`, enabled: false, island: islandCatalog(enabled), keys: {}, rows })
}
page.__arkQuick = (owner, id) => {
  if (owner === scope) {
    page.command = id
  }
}
page.__arkQuery = async (owner, method, id, term) => {
  if (owner === scope && method === 'islandAction') {
    page.action = { id, term }
    return true
  }
  if (owner !== scope || method !== 'island') {
    return false
  }
  try {
    return await host.query(id, term)
  } catch (error) {
    page.lastError = String(error)
    return false
  }
}
