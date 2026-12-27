/** Data-only UI. A panel never supplies component names, URLs, CSS, or executable handlers. */
export type SearchPanelNode =
  | { kind: 'column' | 'row' | 'split' | 'card' | 'list', children: SearchPanelNode[] } |
  { kind: 'grid', columns: number, children: SearchPanelNode[] } |
  { kind: 'clock', text: string, zone: string, style?: 'title' | 'body' } |
  { kind: 'text', text: string, style?: 'body' | 'caption' | 'title' | 'accent' } |
  { kind: 'button', text: string, action: string, icon?: 'left' | 'right', detail?: string, marked?: boolean, style?: 'quiet' | 'accent' | 'primary' | 'key' } |
  { kind: 'result' | 'item', text: string, value: string, action?: string, checked?: boolean } |
  { kind: 'field', id: string, text: string, value?: string }

export type SearchPanelAction = { id: string, title: string } & (
  | { type: 'fill' | 'copy', value: string } |
  { type: 'open', quick?: boolean, params?: Record<string, string> } |
  { type: 'callback' | 'close' }
)
export interface SearchPanel {
  view: SearchPanelNode
  actions?: SearchPanelAction[]
  /** Return and Shift+Return. Only an explicit user action can execute these. */
  primary?: string
  alternate?: string
}
export interface SearchPanelRequest {
  surface?: 'menu' | 'search' | 'island'
  /** A passive activity request is reserved for compiled shell providers. */
  size?: 'compact' | 'detail' | 'activity'
  query: string
  action?: string
  fields: Record<string, string>
}

/** The system draws only user-selected, bounded descriptors. No provider is polled by a clock. */
export type MenuBarTitle = { id: string, label: string } & (
  { format: string, text?: never } | { text: string, format?: never }
)
export interface PanelMenu {
  titles?: readonly MenuBarTitle[]
  /** A title opens only its provider, anchored to that title. */
  standalone?: boolean
  /** Data-only, user-selectable widget. Does not grant access to native services. */
  island?: {
    label: string
    mini?: { text: string, progress?: number, effect?: 'pulse' | 'spark' }
    symbol: 'calendar' | 'timer' | 'checklist' | 'note' | 'chart' | 'widget'
    accepts?: readonly ('text' | 'url' | 'formula' | 'json' | 'color' | 'timestamp')[]
  }
}

// This is the complete grammar shared with the Mac status formatter and settings preview.
const dateTokens = new Set(['yyyy', 'M', 'MM', 'd', 'dd', 'EEE', 'HH', 'mm', 'ss'])
function validFormat(format: unknown) {
  if (typeof format !== 'string' || format.length > 24 || /[^yMdEHms年日月 :./-]/u.test(format)) {
    return false
  }
  const runs = format.match(/y+|M+|d+|E+|H+|m+|s+/g)
  return !!runs && runs.every((token) => dateTokens.has(token))
}

export function validPanelMenu(value: unknown): value is PanelMenu {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some((key) => !['titles', 'standalone', 'island'].includes(key))) {
    return false
  }
  const { titles, island, standalone } = value as PanelMenu
  const ids = new Set<string>()
  const safe = (text: unknown, size: number) => typeof text === 'string' && !!text.trim() && text.length <= size &&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text)
  if ((standalone !== undefined && typeof standalone !== 'boolean') ||
    (island !== undefined && (!island || !safe(island.label, 20) || Object.keys(island).some((key) => !['label', 'symbol', 'accepts', 'mini'].includes(key)) ||
      (island.mini !== undefined && (!island.mini || !safe(island.mini.text, 4) ||
        Object.keys(island.mini).some((key) => !['text', 'progress', 'effect'].includes(key)) ||
        (island.mini.effect !== undefined && !['pulse', 'spark'].includes(island.mini.effect)) ||
        (island.mini.progress !== undefined && (!Number.isInteger(island.mini.progress) || island.mini.progress < 0 || island.mini.progress > 100)))) ||
        (island.accepts !== undefined && (!Array.isArray(island.accepts) || island.accepts.length > 6 ||
          new Set(island.accepts).size !== island.accepts.length ||
            island.accepts.some((type) => !['text', 'url', 'formula', 'json', 'color', 'timestamp'].includes(type)))) ||
            !['calendar', 'timer', 'checklist', 'note', 'chart', 'widget'].includes(island.symbol)))) {
    return false
  }
  return titles === undefined || (Array.isArray(titles) && titles.length <= 8 && titles.every((item) => {
    if (!item || typeof item.id !== 'string' || !/^[\w-]{1,32}$/.test(item.id) || ids.has(item.id) ||
      !safe(item.label, 30) || Object.keys(item).length !== 3) {
      return false
    }
    ids.add(item.id)
    return Object.hasOwn(item, 'text')
      ? safe(item.text, 12)
      : Object.hasOwn(item, 'format') && validFormat(item.format)
  }))
}
