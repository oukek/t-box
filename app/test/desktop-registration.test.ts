import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'
import { createServer } from 'vite'
import { dockEntries } from '../src/core/dock/entries'

test('the Dock combines ordered pins and running instances without mutating window order', () => {
  const windows = [
    { key: 'doc-a', appId: 'editor', order: 2 },
    { key: 'preview', appId: 'viewer', order: 3 },
    { key: 'doc-b', appId: 'editor', order: 4 },
  ]
  const groups = dockEntries(['pinned', 'viewer', 'pinned'], windows)
  assert.deepEqual(groups.map(({ id, items }) => [id, items.map((item) => item.key)]), [
    ['pinned', []],
    ['viewer', ['preview']],
    ['editor', ['doc-b', 'doc-a']],
  ])
  assert.equal(windows[0]?.key, 'doc-a')
  assert.deepEqual(dockEntries([], []).map((item) => item.id), [])
})

test('catalog-only apps, trusted roles and maintenance use the same live desktop registration', async () => {
  const dom = new JSDOM('', { url: 'https://host.test/' })
  const globals = ['window', 'document', 'location', 'history', 'localStorage', 'sessionStorage', 'navigator', 'HTMLElement'] as const
  const before = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  for (const key of globals) {
    Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] })
  }
  dom.window.scrollTo = () => {}
  const server = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), server: { middlewareMode: true, hmr: false, watch: null }, logLevel: 'silent' })
  try {
    const { desktopRegistration, applicationModules, syncCatalogModules } = await server.ssrLoadModule('/src/applications/registry.ts')
    const { appCatalog } = await server.ssrLoadModule('/src/core/app-runtime/catalog.ts')
    const { pinnedApplications, canOpenMarket, isDiscoverable } = await server.ssrLoadModule('/src/core/app-runtime/entryPoints.ts')
    const { openMarket, openApplication, navigation } = await server.ssrLoadModule('/src/core/navigation.ts')
    const find = (id: string) => applicationModules.find((m: { manifest: { id: string } }) => m.manifest.id === id)
    const market = find(desktopRegistration.market)
    const entry = (id: string) => ({
      release: { appId: id, releaseId: id + '-1', manifest: { ...market.manifest, id, name: id, skillIds: [] }, kind: 'user', runtime: { type: 'web' }, platforms: ['web'], dock: true },
      installation: { appId: id, status: 'active', generation: 1, releaseId: id + '-1' },
    })
    const incoming = entry('new-editor')
    const entries = [incoming, ...desktopRegistration.dock.map(entry).reverse()]
    appCatalog.entries = entries
    syncCatalogModules(entries)
    assert.equal(find(desktopRegistration.market), market, 'remote metadata cannot replace a trusted module')
    assert.deepEqual(pinnedApplications.value, ['ledger', 'calendar', 'calculator', 'market'])
    await openApplication({ appId: 'new-editor', params: { record: '7' } })
    assert.equal(navigation.application.params.record, '7')
    const component = find('new-editor').component
    syncCatalogModules([...entries, incoming])
    assert.equal(find('new-editor').component, component)
    assert.equal(applicationModules.filter((m: { manifest: { id: string } }) => m.manifest.id === 'new-editor').length, 1)
    appCatalog.marketHidden = true
    assert.equal(isDiscoverable(desktopRegistration.market), false)
    assert.deepEqual(pinnedApplications.value, ['ledger', 'calendar', 'calculator'])
    assert.equal(canOpenMarket(), false)
    assert.equal(canOpenMarket('absent'), false)
    await openMarket('new-editor')
    assert.equal(navigation.application.appId, desktopRegistration.market)
    assert.equal(navigation.application.params.appId, 'new-editor')
    const { setSession } = await server.ssrLoadModule('/src/core/session.ts')
    const { useDesktopWindows } = await server.ssrLoadModule('/src/core/desktop/windows/useDesktopWindows.ts')
    setSession({ token: 'test', user: { id: 'alice', username: 'alice', nickname: 'Alice', createdAt: '2026-01-01' } })
    const workspace = useDesktopWindows()
    await openApplication({ appId: 'new-editor' })
    await openApplication({ appId: 'new-editor' }, { newWindowTitle: 'Second' })
    assert.equal(workspace.windows.value.length, 3)
    const { runningManifests } = await server.ssrLoadModule('/src/core/app-runtime/runningManifest.ts')
    const { useApplicationInventory } = await server.ssrLoadModule('/src/core/desktop/management/inventory.ts')
    const inventory = useApplicationInventory(() => workspace.windows.value, () => workspace.activeKey.value)
    const editor = () => inventory.value.find((row: { app: { id: string } }) => row.app.id === 'new-editor')
    runningManifests.set('new-editor', { ...incoming.release.manifest, version: '1.2.3' })
    assert.equal(editor().windows[0].title, 'Second')
    assert.equal(editor().windows[0].version, undefined)
    assert.equal(editor().windows[1].version, '1.2.3')
    const remainingKey = editor().windows[0].item.key
    await workspace.closeWindow(editor().windows[1].item)
    assert.equal(editor().windows.length, 1)
    assert.equal(workspace.activeKey.value, remainingKey)
    assert.equal(editor().windows[0].item.key, remainingKey)
    runningManifests.delete('new-editor')
    await openApplication({ appId: 'new-editor' }, { newWindowTitle: 'Third' })
    appCatalog.stale = true
    appCatalog.entries = entries.slice(1)
    await Promise.resolve()
    assert.equal(workspace.windows.value.length, 3)
    appCatalog.entries = entries
    appCatalog.stale = false
    await Promise.resolve()
    appCatalog.entries = entries.slice(1)
    syncCatalogModules(appCatalog.entries)
    await Promise.resolve()
    assert.equal(workspace.windows.value.length, 1)
    assert.equal(navigation.application.appId, desktopRegistration.market)
    appCatalog.entries = []
    syncCatalogModules([])
    assert.equal(editor(), undefined)
    assert.equal(find('new-editor'), undefined)
    assert.equal(find(desktopRegistration.market), market)
    assert.deepEqual(pinnedApplications.value, [])
    await assert.rejects(openApplication({ appId: 'new-editor' }))
    await assert.rejects(openMarket('new-editor'), { code: 'CAPABILITY_UNAVAILABLE' })
  } finally {
    await server.close()
    dom.window.close()
    for (const key of globals) {
      const descriptor = before.get(key)
      if (descriptor) {
        Object.defineProperty(globalThis, key, descriptor)
      } else {
        Reflect.deleteProperty(globalThis, key)
      }
    }
  }
})
