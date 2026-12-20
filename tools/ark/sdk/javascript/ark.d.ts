// eslint-disable-next-line no-var -- Merge the ambient declaration from lib.dom when present.
declare var console: Console

/** Types for the launcher plugin runtime. QuickJS injects ark at invocation. */
declare namespace Ark {
  type Permission = 'clipboard.write' | 'storage.local' | 'application.open' | 'file.read' | 'network.get'
  type Strings = Record<string, string>
  type Style = 'body' | 'caption' | 'title' | 'accent'
  interface Context {
    /** Everything after the plugin's trigger. */
    readonly query: string
    /** Empty on initial rendering, otherwise the submitted action ID. */
    readonly action: string
    readonly permissions: readonly Permission[]
    readonly fields: Readonly<Strings>
    readonly state: Readonly<Strings>
    readonly storage: Readonly<Strings>
    /** UTF-8 text supplied by a user-approved file or network action. */
    readonly data?: string
  }

  interface Group {
    kind: 'column' | 'row' | 'card' | 'split' | 'list'
    children: Node[]
  }
  interface Text {
    kind: 'text'
    text: string
    style?: Style
  }
  interface Field {
    kind: 'field'
    id: string
    text: string
    value?: string
  }
  interface Button {
    kind: 'button'
    text: string
    action: string
    style?: 'primary' | 'accent' | 'quiet' | 'key'
    detail?: string
    marked?: boolean
  }
  interface Grid {
    kind: 'grid'
    columns: number
    children: (Button | Text)[]
  }
  interface Clock {
    kind: 'clock'
    text: string
    zone: string
    style: 'title' | 'body'
  }
  interface Value {
    text: string
    value: string
    action?: string
  }
  interface Item extends Value {
    kind: 'item'
    checked?: boolean
  }
  type Result = (Value & { kind: 'result' }) | Item
  interface Html {
    kind: 'html'
    text: string
  }
  type Node = Group | Grid | Clock | Text | Field | Button | Result
  type Child = Node | readonly Node[] | null | undefined | false
  type Action = { id: string, title: string } & (
    | { type: 'copy' | 'fill' | 'open' | 'get', value: string } |
    { type: 'callback' | 'close' | 'file', value?: never }
  )
  interface Panel {
    /** HTML is supported only at the root. */
    view: Node | Html
    actions?: Action[]
    /** Return. Defaults to the first action. */
    primary?: string
    /** Shift+Return. */
    alternate?: string
    /** Replaces transient state for the current query. */
    state?: Strings
    /** Replaces preferences after a callback with storage.local granted. */
    storage?: Strings
  }
  type Search = (query: string, context: Context) => Panel | Promise<Panel>
  type OnAction = (action: string, context: Context) => Panel | Promise<Panel>

  interface SDK {
    /** Text, field and result limits are measured in UTF-8 bytes. */
    utf8Length(value: string): number
    column(...children: Child[]): Group
    row(...children: Child[]): Group
    card(...children: Child[]): Group
    list(...children: Child[]): Group
    split(left: Node, right: Node): Group
    /** Up to 56 text/button cells, 1–8 columns. */
    grid(columns: number, ...cells: (Text | Button | readonly (Text | Button)[])[]): Grid
    /** An IANA time zone. The host updates the time without rerunning your plugin. */
    clock(text: string, zone: string, style?: Clock['style']): Clock
    text(text: string | number, style?: Style): Text
    button(title: string, action: string, style?: Button['style'], detail?: string, marked?: boolean): Button
    field(id: string, label: string, value?: string): Field
    result(text: string, value: string | number, action?: string): Result
    item(text: string, value: string | number, action?: string, checked?: boolean): Item
    /** Empty source selects the template declared in plugin.json. */
    html(source: string): Html
    /** Captured only when the host explicitly enables developer diagnostics. */
    log(...values: unknown[]): void
  }
}

declare const ark: Readonly<Ark.SDK>

// Merge with DOM types in editors, without requiring DOM globals at runtime.
interface Console {
  log(...values: unknown[]): void
  info(...values: unknown[]): void
  debug(...values: unknown[]): void
  warn(...values: unknown[]): void
  error(...values: unknown[]): void
}
