/** Data-only UI. A panel never supplies component names, URLs, CSS, or executable handlers. */
export type SearchPanelNode =
  | { kind: 'column' | 'row' | 'split' | 'card' | 'list', children: SearchPanelNode[] } |
  { kind: 'text', text: string, style?: 'body' | 'caption' | 'title' | 'accent' } |
  { kind: 'button', text: string, action: string } |
  { kind: 'result' | 'item', text: string, value: string, action?: string } |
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
  query: string
  action?: string
  fields: Record<string, string>
}
