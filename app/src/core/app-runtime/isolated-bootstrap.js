// Injected as source into a fresh opaque document. No host imports, account data or SDK permissions.
(() => {
  const script = document.currentScript
  const { host, proof } = script.dataset
  const nonce = script.nonce
  script.remove()

  async function mount({ entryUrl, bundle }) {
    const base = new URL(entryUrl)
    const url = (path) => new URL(path, base).href
    const html = new DOMParser().parseFromString(await bundle.get('index.html').text(), 'text/html')
    const assets = new Map()
    const imports = Object.create(null)
    for (const [path, blob] of bundle) {
      if (!/\.(?:js|mjs|css|html)$/.test(path)) {
        assets.set(url(path), URL.createObjectURL(blob))
      }
    }
    // Blob modules have no directory. Resolve the emitted relative chunk names
    // against their original package paths; the import map also handles cycles.
    const modules = new Map()
    for (const [path, blob] of bundle) {
      if (!/\.(?:js|mjs)$/.test(path) || path === 'tbox-offline.js') {
        continue
      }
      const source = (await blob.text()).replace(/(["'`])(\.\.?\/[\w@./-]+)\1/g, (literal, quote, relative) => {
        const absolute = new URL(relative, url(path)).href
        if (!absolute.startsWith(base.href) || !bundle.has(absolute.slice(base.href.length))) {
          return literal
        }
        return quote + (assets.get(absolute) || absolute) + quote
      })
      const objectUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
      imports[url(path)] = objectUrl
      modules.set(url(path), objectUrl)
    }
    const map = document.createElement('script')
    map.type = 'importmap'
    map.nonce = nonce
    map.textContent = JSON.stringify({ imports })
    document.head.append(map)
    document.documentElement.lang = html.documentElement.lang
    document.title = html.title
    // Keep document-relative static GETs and downloads inside the verified
    // package. CSP blocks the network for every other request.
    const resources = new Map()
    for (const [path] of bundle) {
      const asset = assets.get(url(path))
      if (asset) {
        resources.set(new URL(path, document.baseURI).href, asset)
      }
    }
    const fetchResource = window.fetch.bind(window)
    window.fetch = async (input, options) => {
      if (!(input instanceof Request) && (options?.method || 'GET').toUpperCase() === 'GET') {
        const asset = resources.get(new URL(input, document.baseURI).href)
        if (asset) {
          return fetchResource(asset, options)
        }
      }
      return fetchResource(input, options)
    }
    document.addEventListener('click', (event) => {
      const link = event.target.closest?.('a[download]')
      const asset = link && resources.get(link.href)
      if (asset) {
        link.href = asset
      }
    }, true)
    const styles = [...html.querySelectorAll('link[rel="stylesheet"][href]')].map((node) => url(node.getAttribute('href')).slice(base.href.length))
    const entries = [...html.querySelectorAll('script[type="module"][src]')].map((node) => url(node.getAttribute('src'))).filter((src) => src !== url('tbox-offline.js'))
    html.querySelectorAll('script,base,meta,link').forEach((node) => node.remove())
    document.body.replaceChildren(...html.body.childNodes)
    for (const path of new Set([...styles, ...[...bundle.keys()].sort()])) {
      const blob = bundle.get(path)
      if (blob && path.endsWith('.css')) {
        const css = (await blob.text()).replace(/url\((["']?)([^)"']+)\1\)/g, (literal, _, relative) => {
          const asset = assets.get(new URL(relative, url(path)).href)
          return asset ? 'url(' + asset + ')' : literal
        })
        const style = document.createElement('style')
        style.textContent = css
        document.head.append(style)
        // Vite's lazy chunk loader checks for an existing stylesheet before loading it.
        const link = document.createElement('link')
        link.rel = 'stylesheet'
        link.href = url(path)
        link.disabled = true
        document.head.append(link)
      }
    }
    if (!entries.length || entries.some((entry) => !modules.has(entry))) {
      throw new Error('应用入口不完整')
    }
    for (const entry of entries) {
      await import(modules.get(entry))
    }
  }

  function accept(event) {
    if (event.source !== parent || event.origin !== host || event.data !== 'tbox.bootstrap' || event.ports.length !== 1) {
      return
    }
    window.removeEventListener('message', accept)
    const [port] = event.ports
    port.onmessage = async ({ data }) => {
      try {
        port.onmessage = null
        await mount(data)
        port.onmessage = (message) => {
          port.close()
          // Preserve the public SDK handshake for already published clients.
          window.dispatchEvent(new MessageEvent('message', { source: parent, origin: host, data: message.data, ports: message.ports }))
        }
        port.postMessage('mounted')
      } catch {
        port.postMessage('failed')
      }
    }
    port.postMessage(proof)
  }
  window.addEventListener('message', accept)
})()
