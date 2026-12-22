import type { PanelMenu, SearchPanel, SearchPanelRequest } from '@t-box/app-contracts'
import type { AppTransport } from './index.js'
import { createApplicationRequestId, validPanelMenu } from '@t-box/app-contracts'
import { SdkErrorCode } from './error-codes.js'

export type SearchPanelRenderer = (request: SearchPanelRequest & { signal: AbortSignal }) => SearchPanel | Promise<SearchPanel>

export function createSearchPanels(call: AppTransport['call']) {
  let registration: { id: string, render: SearchPanelRenderer } | undefined
  const pending = new Map<string, AbortController>()
  function clear() {
    registration = undefined
    for (const controller of pending.values()) {
      controller.abort()
    }
    pending.clear()
  }
  async function registerPanel(render: SearchPanelRenderer, options?: { previewOnSelect?: boolean, menu?: PanelMenu }) {
    if (options?.menu !== undefined && !validPanelMenu(options.menu)) {
      throw SdkErrorCode.INVALID_ARGUMENTS('菜单栏展示项无效')
    }
    if (options?.previewOnSelect !== undefined && typeof options.previewOnSelect !== 'boolean') {
      throw SdkErrorCode.INVALID_ARGUMENTS('previewOnSelect 必须为布尔值')
    }
    if (registration || typeof render !== 'function') {
      throw SdkErrorCode.INVALID_ARGUMENTS('每个窗口只能注册一个搜索面板')
    }
    const item = { id: createApplicationRequestId(), render }
    registration = item
    try {
      await call('search.registerPanel', { registrationId: item.id, ...(options?.menu && { menu: options.menu }), ...(options?.previewOnSelect && { previewOnSelect: true }) })
    } catch (error) {
      if (registration === item) {
        clear()
      }
      throw error
    }
    return async () => {
      if (registration === item) {
        clear()
        await call('search.unregisterPanel', { registrationId: item.id })
      }
    }
  }
  function receive(name: string, data: unknown) {
    if (name === 'search.cleared') {
      clear()
      return
    }
    const item = registration
    const message = data as SearchPanelRequest & { registrationId: string, requestId: string }
    if (!item || message?.registrationId !== item.id) {
      return
    }
    const { requestId, registrationId } = message
    if (name === 'search.cancel') {
      pending.get(requestId)?.abort()
      pending.delete(requestId)
      return
    }
    const controller = new AbortController()
    pending.set(requestId, controller)
    const { query, action, fields } = message
    void Promise.resolve().then(() => {
      if (!controller.signal.aborted) {
        return item.render({ query, action, fields, ...(message.surface && { surface: message.surface }), ...(message.surface === 'island' && message.size && { size: message.size }), signal: controller.signal })
      }
    }).then(async (panel) => {
      if (!controller.signal.aborted) {
        await call('search.respond', { registrationId, requestId, panel })
      }
    }).catch(() => {
      if (!controller.signal.aborted) {
        return call('search.respond', { registrationId, requestId, panel: null }).catch(() => {})
      }
    }).finally(() => pending.delete(requestId))
  }
  return { registerPanel, receive, clear }
}
