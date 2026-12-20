import type { PanelEntry } from '../../search-panels/match'
import type { Entry } from './model'

/** A quick command can own arguments while the app row independently owns a selection preview. */
export function panelEntry(row: Entry, rows: readonly Entry[], source: (PanelEntry & { panelId: string }) | undefined, prefix?: string) {
  const custom = source && !source.selectionOnly && (row.input || (!row.action && !rows.some((item) => item.appId === row.appId && item.input)))
  return {
    previewId: source?.previewOnSelect && (!row.action || custom) ? source.panelId : undefined,
    input: custom
      ? { name: source.name, prefix: source.prefix, pattern: source.pattern, panel: true, panelId: source.panelId, search: false }
      : row.input && { ...row.input, prefix },
  }
}
