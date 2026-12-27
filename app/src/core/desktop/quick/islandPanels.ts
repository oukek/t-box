import type { SearchPanelRequest } from '@t-box/app-contracts'
import type { PanelSource } from '../../search-panels/sources'
import { validPanelMenu } from '@t-box/app-contracts'
import { createPanelSession } from '../../search-panels/session'

type Source = PanelSource & { panelId: string }
type Size = NonNullable<SearchPanelRequest['size']> | 'menu'
interface Slot { source: Source, size: Size, session: ReturnType<typeof createPanelSession> }

export function islandCatalog(sources: readonly Source[]) {
  return sources.flatMap((source) => {
    const menu = source.provider?.menu ?? source.registration?.menu
    if (!validPanelMenu(menu) || !menu.island || source.appId.startsWith('@')) {
      return []
    }
    return [{ id: source.panelId, appId: source.appId, name: source.name, ...menu.island, role: source.provider?.islandRole ?? 'widget' }]
  })
}

/**
 * Instances are minted by the native container, never by a provider. An instance stays bound
 * to the original source, request size, and action ticket until explicit disposal.
 */
export function createIslandPanels(options: {
  sources(): readonly Source[]
  refresh(slot: string): void
  open: Parameters<typeof createPanelSession>[0]['open']
}) {
  const slots = new Map<string, Slot>()
  const retryScopes = new Map<Source, object>()
  function remove(key: string) {
    const slot = slots.get(key)
    slots.delete(key)
    slot?.session.clear()
  }
  function prune() {
    const current = options.sources()
    for (const provider of retryScopes.keys()) {
      if (!current.includes(provider)) {
        retryScopes.delete(provider)
      }
    }
    for (const [key, slot] of slots) {
      if (!current.includes(slot.source)) {
        remove(key)
      }
    }
  }
  function clear() {
    retryScopes.clear()
    for (const key of slots.keys()) {
      remove(key)
    }
  }
  async function query(key: string, body: string) {
    if (!/^[\w-]{1,64}$/.test(key) || body.length > 164000) {
      return false
    }
    const { method, id, term, size } = JSON.parse(body) as { method: string, id: string, term: string, size: Size }
    if (method === 'panelCancel') {
      remove(key)
      return true
    }
    prune()
    const existing = slots.get(key)
    if (method === 'panelAction') {
      if (!existing || size !== existing.size) {
        return false
      }
      const action = JSON.parse(term) as { id: string, fields: unknown, copied?: boolean }
      return existing.session.invoke(id, action.id, action.fields, action.copied === true)
    }
    if (method !== 'panel' || !['compact', 'detail', 'activity', 'menu'].includes(size) ||
      typeof term !== 'string' || term.length > (size === 'detail' ? 2000 : 120)) {
      return false
    }
    const sources = options.sources()
    const source = sources.find((item) => item.panelId === id)
    if (!source || !islandCatalog([source]).length ||
      (size === 'menu' && (source.provider?.islandRole !== 'schedule' || !source.provider.menu?.standalone)) ||
      (size === 'activity' && !['schedule', 'focus'].includes(source.provider?.islandRole ?? ''))) {
      return false
    }
    if (existing) {
      return existing.source === source && existing.size === size && existing.session.render(source, term)
    }
    if (slots.size >= 32) {
      return false
    }
    if (size === 'detail' && source.provider && !retryScopes.has(source)) {
      retryScopes.set(source, {})
    }
    const session = createPanelSession({
      surface: size === 'menu' ? 'menu' : 'island',
      size: size === 'menu' ? undefined : size,
      retryScope: size === 'detail' ? retryScopes.get(source) : undefined,
      current: (item) => slots.get(key)?.session === session && item === source && options.sources().includes(source),
      invalidate: () => options.refresh(key),
      open: options.open,
      async copy() {
        throw new DOMException('未收到系统剪贴板确认', 'NotAllowedError')
      },
    })
    slots.set(key, { source, size, session })
    return session.render(source, term)
  }
  return { query, prune, clear }
}
