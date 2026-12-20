/** Data-only UI. A panel never supplies component names, URLs, CSS, or executable handlers. */
export type SearchPanelNode =
  | { kind: 'column' | 'row' | 'split' | 'card' | 'list', children: SearchPanelNode[] } |
  { kind: 'grid', columns: number, children: SearchPanelNode[] } |
  { kind: 'clock', text: string, zone: string, style?: 'title' | 'body' } |
  { kind: 'text', text: string, style?: 'body' | 'caption' | 'title' | 'accent' } |
  { kind: 'button', text: string, action: string, detail?: string, marked?: boolean, style?: 'quiet' | 'accent' | 'primary' | 'key' } |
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
  surface?: 'menu' | 'search'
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
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some((key) => key !== 'titles')) {
    return false
  }
  const titles = (value as PanelMenu).titles
  const ids = new Set<string>()
  const safe = (text: unknown, size: number) => typeof text === 'string' && !!text.trim() && text.length <= size &&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text)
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
