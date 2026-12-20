import type { SearchPanelAction, SearchPanelNode } from '@t-box/app-contracts'
import type { ClientApplicationModule, ShellSearchPanel } from '@t-box/app-shell-sdk'
import type { BoardEntry } from '@t-box/whiteboard-contracts'
import type { Component } from 'vue'
import { APPLICATION_CONTRACT_VERSION } from '@t-box/app-contracts'
import { manifest, parseBoardParams } from '@t-box/whiteboard-contracts'
import { defineAsyncComponent } from 'vue'

const searchPanel: ShellSearchPanel = {
  menu: {},
  selectionOnly: true,
  previewOnSelect: true,
  usesApi: true,
  async render({ api, signal }) {
    const actions: SearchPanelAction[] = []
    const button = (
      id: string,
      title: string,
      params: Record<string, string>,
      quick = true,
    ): SearchPanelNode => {
      actions.push({ type: 'open', id, title, quick, params })
      return {
        kind: 'button',
        action: id,
        text: title,
        ...(id === 'draw' ? { style: 'accent' as const } : {}),
      }
    }
    const children: SearchPanelNode[] = [
      {
        kind: 'row',
        children: [
          { kind: 'text', style: 'title', text: '画板' },
          button('gallery', '打开画板库', {}, false),
        ],
      },
      {
        kind: 'grid',
        columns: 2,
        children: [
          button('draw', '随手画板', { start: 'draw' }),
          button('continue', '继续上次', { start: 'continue' }),
          button('flow', '流程图', { start: 'flow' }),
          button('mind', '思维导图', { start: 'mind' }),
        ],
      },
    ]
    if (api) {
      const response = await api
        .invoke<{ rows: BoardEntry[] }>('list', { recent: true }, { signal })
        .catch(() => undefined)
      signal.throwIfAborted()
      if (response?.rows.length) {
        children.push(
          { kind: 'text', text: '最近的账号画板', style: 'caption' },
          {
            kind: 'list',
            children: response.rows.map(({ id, title }, index) =>
              button('board-' + index, title, { boardId: id }),
            ),
          },
        )
      }
    }
    return { panel: { view: { kind: 'column', children }, actions, primary: 'draw', alternate: 'continue' } }
  },
}
export function createWhiteboardShellModule(
  load: () => Promise<{ default: Component }>,
): ClientApplicationModule {
  return {
    contractVersion: APPLICATION_CONTRACT_VERSION,
    manifest,
    navigation: 'feature',
    component: defineAsyncComponent(load),
    installation: { kind: 'system' },
    parseParams: parseBoardParams,
    props: (params, context) => ({
      appId: manifest.id,
      nativeWindow: true,
      params,
      openRevision: context.openRevision,
      persistentNavigation: true,
    }),
    sdk: { storage: true, methodCapabilities: { generate: 'ai' } },
    searchPanel,
    quickDocument: { action: 'draw', defaultKey: 'Ctrl+Cmd+B', width: 640, height: 460 },
  }
}
