import type { PanelEntry } from './match'

/** Preserve the regular search order, except for exact matches. Separate suggestions from actual hits. */
export function panelCandidates<T extends { name: string, id: string }>(
  apps: readonly T[],
  term: string,
  entries: ReadonlyMap<string, PanelEntry>,
) {
  const query = term.trim().toLowerCase()
  function rank(app: T) {
    if (!query) {
      return 1
    }
    const labels = [app.name, app.id].map((label) => label.toLowerCase())
    return labels.includes(query) ? 2 : labels.some((label) => label.includes(query)) ? 1 : 0
  }
  const matched = apps.filter(rank).sort((a, b) => rank(b) - rank(a)).slice(0, 8)
  const supports = (app: T) => !!entries.get(app.id)?.previewOnSelect
  const extra = query && matched.length < 5 && matched.some(supports)
    ? apps.filter((app) => supports(app) && !matched.includes(app)).slice(0, 6 - matched.length)
    : []
  return { apps: matched.concat(extra), extraStart: extra.length ? matched.length : -1 }
}
