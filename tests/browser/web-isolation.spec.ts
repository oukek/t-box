import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { isolatedDocument, mountIsolatedFrame } from '../../app/src/core/app-runtime/isolatedFrame'
import { APPLICATION_FRAME_SANDBOX } from '../../app/src/core/app-runtime/sandbox'

test('统一产物域名下的窗口互不可读，只在各自验证后的端口接收 SDK 消息', async ({ page }) => {
  const host = 'https://host.test'
  const source = readFileSync('app/src/core/app-runtime/isolated-bootstrap.js', 'utf8')
  await page.route(host + '/', (route) => route.fulfill({ contentType: 'text/html', body: '<body></body>' }))
  await page.goto(host)
  await page.addScriptTag({ content: 'window.mountFrame = ' + mountIsolatedFrame.toString() })
  const results = await page.evaluate(async ({ documents, sandbox }) => {
    const mount = (window as Window & { mountFrame: typeof mountIsolatedFrame }).mountFrame
    const frames = documents.map(({ html }) => {
      const frame = document.createElement('iframe')
      frame.setAttribute('sandbox', sandbox)
      frame.srcdoc = html
      const loaded = new Promise<void>((resolve) => {
        frame.onload = () => resolve()
      })
      document.body.append(frame)
      return { frame, loaded }
    })
    return Promise.all(frames.map(async ({ frame, loaded }, i) => {
      await loaded
      const entry = 'https://apps.test/' + i + '/'
      const bundle = new Map([
        ['index.html', new Blob(['<script type="module" src="./index.js"></script>'])],
        ['index.js', new Blob([`
          import { id } from './id.js'
          const asset = await fetch(new URL('test.json', document.baseURI)).then(r => r.json())
          window.onmessage = async e => {
            const denied = []
            for (const read of [
              () => parent.document, () => parent.frames[1-id].document, () => localStorage,
              () => sessionStorage, () => indexedDB.open('test'), () => document.cookie,
              () => caches.keys(), () => navigator.serviceWorker.getRegistrations()
            ]) {
              try { await read() } catch (error) { denied.push(error.name) }
            }
            const lazy = await import('./lazy.js')
            e.ports[0].postMessage([id, asset.id, lazy.default, e.data, self.origin, denied])
          }
        `])],
        ['id.js', new Blob(['export const id = ' + i])],
        ['lazy.js', new Blob(['export default ' + i])],
        ['test.json', new Blob([JSON.stringify({ id: i })])],
      ])
      const port = await mount(frame, documents[i].proof, entry, bundle, AbortSignal.timeout(5000))
      const channel = new MessageChannel()
      port.postMessage('sdk-' + i, [channel.port2])
      return new Promise((resolve) => {
        channel.port1.onmessage = (event) => resolve(event.data)
      })
    }))
  }, { documents: [isolatedDocument(source, host, false), isolatedDocument(source, host, false)], sandbox: APPLICATION_FRAME_SANDBOX })
  expect(results).toEqual([0, 1].map((i) => [i, i, i, 'sdk-' + i, 'null', Array.from({ length: 8 }).fill('SecurityError')]))
})
