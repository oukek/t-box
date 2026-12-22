// Real application renderers against intentionally fictional records. No personal containers or credentials.
import { writeFile } from 'node:fs/promises'
import process from 'node:process'
import { createIslandPanels, islandCatalog } from '../../../../app/src/core/desktop/quick/islandPanels'
import { menuBarCatalog, resolveMenuBar } from '../../../../app/src/core/desktop/quick/menuBar'
import { createPanelSession } from '../../../../app/src/core/search-panels/session'
import { sources } from './providers.mts'

async function generate() {
  const host = createIslandPanels({ sources: () => sources, async open() {}, refresh() {} })
  const entries: Record<string, unknown> = {}
  for (const { panelId, provider } of sources) {
    for (const size of ['compact', 'detail', 'activity']) {
      if (size === 'activity' && !['focus', 'schedule'].includes(provider.islandRole!)) {
        continue
      }
      const slot = crypto.randomUUID()
      const payload = JSON.stringify({ size, method: 'panel', term: '', id: panelId })
      entries[`${panelId}.${size}`] = await host.query(slot, payload)
      if (provider.islandRole === 'notes' && size === 'detail') {
        entries[`${panelId}.${size}.compose`] = await host.query(slot, JSON.stringify({ size, method: 'panel', term: 'compose', id: panelId }))
      }
      await host.query(slot, JSON.stringify({ method: 'panelCancel' }))
    }
  }
  const standalone = resolveMenuBar(menuBarCatalog(sources), { panel: 'auto', icon: true, titles: ['renamed-0:day'] })
  const menu = createPanelSession({ surface: 'menu', current: () => true, async open() {}, async copy() {}, invalidate() {} })
  await menu.render(sources[0]!, '')
  await new Promise(resolve => setImmediate(resolve))
  const month = await menu.render(sources[0]!, '')
  await writeFile(process.argv[2]!, JSON.stringify({ catalog: islandCatalog(sources), entries, standalone, month }))
}

void generate()
