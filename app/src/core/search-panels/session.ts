import type { SearchPanel, SearchPanelNode, SearchPanelRequest } from '@t-box/app-contracts'
import type { ShellPanelActivity } from '@t-box/app-shell-sdk'
import type { PanelSource } from './sources'
import { createApplicationRequestId } from '@t-box/app-contracts'
import { replacePanelQuery } from './match'
import { validFields, validPanel } from './validate'

export interface PanelPresentation {
  ticket: string
  name: string
  panel: SearchPanel
  activity?: ShellPanelActivity
}
interface ActivePanel extends PanelPresentation {
  query: string
  source: PanelSource
  accepted?: (action: string) => Promise<void>
  externalLinks?: Record<string, string>
  busy: boolean
}
export function panelFields(node: SearchPanelNode, fields: Record<string, string> = {}) {
  if (node.kind === 'field') {
    fields[node.id] = node.value ?? ''
  } else if ('children' in node) {
    for (const child of node.children) {
      panelFields(child, fields)
    }
  }
  return fields
}

/** One session per search surface. A ticket can only execute actions from its own rendered view. */
export function createPanelSession(options: {
  surface?: SearchPanelRequest['surface']
  size?: SearchPanelRequest['size']
  retryScope?: object
  current(source: PanelSource): boolean
  invalidate(): void
  saveFailed?(): void
  open(appId: string, params: Record<string, string>, quick: boolean): Promise<void>
  copy(value: string): Promise<void>
}) {
  let controller: AbortController | undefined
  let active: ActivePanel | undefined
  let source: PanelSource | undefined
  let memory = new Map<string, string>()
  function cancel() {
    active = undefined
    controller?.abort()
    controller = undefined
  }
  function clear() {
    cancel()
    source = undefined
    memory = new Map()
  }
  async function render(next: PanelSource, query: string, action?: string, fields: Record<string, string> = {}): Promise<PanelPresentation | undefined> {
    if (next !== source) {
      clear()
    }
    cancel()
    if (query.length > 2000 || !options.current(next)) {
      return
    }
    source = next
    controller = new AbortController()
    const signal = controller.signal
    const current = () => !signal.aborted && options.current(next)
    const request = { query, action, fields, ...(options.surface && { surface: options.surface }), ...(options.surface === 'island' && { size: options.size }) }
    let panel: unknown
    let refresh: Promise<void> | undefined
    let accepted: ActivePanel['accepted']
    let activity: ActivePanel['activity']
    let externalLinks: ActivePanel['externalLinks']
    if (next.provider) {
      // An explicit acceptance may finish after the input changes. It still needs
      // the original account, version, installation and storage permission.
      let committing = false
      const storage = next.storage?.(() => {
        if (!options.current(next) || (signal.aborted && !committing)) {
          throw new DOMException('面板已关闭', 'AbortError')
        }
      })
      const stop = storage?.subscribe(() => {
        if (current() && active && !active.busy) {
          options.invalidate()
        }
      })
      if (stop) {
        signal.addEventListener('abort', stop, { once: true })
      }
      const result = await next.provider.render({ ...request, signal, storage, memory, retryScope: options.retryScope, api: next.api?.(signal, current) })
      refresh = result.refresh
      panel = result.panel
      if (options.surface === 'island') {
        activity = result.activity
        externalLinks = result.externalLinks
      }
      const accept = result.accepted
      if (accept) {
        accepted = async (id) => {
          committing = true
          try {
            await accept(id)
          } finally {
            committing = false
          }
        }
      }
    } else if (next.registration) {
      panel = await next.registration.render(request, signal)
    }
    if (!current() || !validPanel(panel)) {
      return
    }
    const presentation = { ticket: createApplicationRequestId(), name: next.name, panel, ...(activity && { activity }) }
    active = { ...presentation, source: next, query, accepted, externalLinks, busy: false }
    if (refresh) {
      void refresh.then(() => {
        if (current() && active?.ticket === presentation.ticket && !active.busy) {
          options.invalidate()
        }
      }).catch(() => { /* A cancelled background read must not replace a usable local view. */ })
    }
    return presentation
  }
  async function invoke(ticket: string, id: string, fields: unknown, nativeCopy = false) {
    const current = active
    const action = current?.panel.actions?.find((action) => action.id === id)
    if (!current || current.busy || current.ticket !== ticket || !action || !options.current(current.source) ||
      !validFields(fields, new Set(Object.keys(panelFields(current.panel.view))))) {
      return
    }
    current.busy = true
    try {
      if (action.type === 'callback') {
        const pending = render(current.source, current.query, id, fields)
        const attempt = controller
        try {
          const updated = await pending
          if (updated) {
            return { type: 'render' as const, updated }
          }
          if (attempt && controller === attempt && options.current(current.source)) {
            throw new DOMException('面板未能更新', 'InvalidStateError')
          }
          return
        } catch (cause) {
          // Keep the visible ticket retryable only if the failed request still
          // belongs to this exact selection. Never restore a superseded ticket.
          if (attempt && controller === attempt && options.current(current.source)) {
            active = current
          }
          throw cause
        }
      }
      if (action.type === 'copy' && !nativeCopy) {
        await options.copy(action.value)
      }
      if (active !== current || !options.current(current.source)) {
        return
      }
      const completion = current.accepted?.(id)
      if (action.type === 'fill') {
        // Do not leave the old expression in the field while a sibling window
        // holds the device-store lock. The user's very next key edits the answer.
        if (options.surface === 'menu' || options.surface === 'island') {
          await completion
          if (current !== active || !options.current(current.source)) {
            return
          }
          const updated = await render(current.source, action.value)
          return updated && { type: 'render' as const, updated }
        }
        const text = replacePanelQuery(current.source, action.value)
        cancel()
        void completion?.catch(() => {
          if (source === current.source && options.current(current.source)) {
            options.saveFailed?.()
          }
        })
        return { type: 'fill' as const, text }
      }
      await completion
      if (active !== current || !options.current(current.source)) {
        return
      }
      if (action.type === 'open') {
        await options.open(current.source.appId, action.params ?? {}, !!action.quick)
      }
      if (action.type === 'close' && current.externalLinks && Object.hasOwn(current.externalLinks, id)) {
        const url = new URL(current.externalLinks[id]!)
        if (url.protocol !== 'https:' || url.username || url.password || url.port || url.href.length > 2048) {
          throw new DOMException('链接不可用', 'NotAllowedError')
        }
        clear()
        return { type: 'external' as const, url: url.href }
      }
      if (active !== current || !options.current(current.source)) {
        return
      }
      clear()
      return { type: 'close' as const, opened: action.type === 'open' && !action.quick }
    } catch (cause) {
      current.busy = false
      throw cause
    }
  }
  function discardStaleSource() {
    if (source && !options.current(source)) {
      clear()
    }
  }
  return { render, clear, invoke, discardStaleSource }
}
