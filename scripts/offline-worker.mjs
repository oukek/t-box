/* global caches */
/** Generate a public-static-only worker. No API responses, tokens or SDK data enter Cache Storage. */
export function createOfflineWorker(manifest) {
  function worker(manifest) {
    const scope = new URL(globalThis.registration.scope)
    const prefix = `tbox-static-v1:${scope.pathname}:`
    const name = prefix + manifest.version
    const url = (path) => new URL(path, scope).href
    const packageName = `tbox-package-v1:${scope.pathname}`
    const marker = url('__tbox_complete__')
    const shellMarker = url('__tbox_shell_complete__')
    globalThis.addEventListener('install', (event) => {
      event.waitUntil((async () => {
        const cache = await caches.open(name)
        try {
          for (const file of manifest.files) {
            const prepared = manifest.application ? await caches.open(packageName) : null
            const ready = prepared && await prepared.match(marker)
            const response = (ready && await prepared.match(url(file.path))) || await fetch(url(file.path), { credentials: 'omit', cache: 'no-store', redirect: 'error' })
            if (!response.ok || response.type === 'opaque') {
              throw new Error('Static asset unavailable')
            }
            const bytes = await response.clone().arrayBuffer()
            const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((byte) => byte.toString(16).padStart(2, '0')).join('')
            if (digest !== file.sha256) {
              throw new Error('Static asset integrity mismatch')
            }
            await cache.put(url(file.path), response)
          }
          if (!manifest.application) {
            await cache.put(shellMarker, new Response(manifest.version))
          }
        } catch (error) {
          await caches.delete(name)
          throw error
        }
      })())
      // No skipWaiting: an update never takes over a running version mid-session.
    })
    globalThis.addEventListener('activate', (event) => {
      event.waitUntil((async () => {
        const previous = (await caches.keys()).filter((key) => key.startsWith(prefix) && key !== name)
        // The first page still needs lazy window chunks after going offline.
        // Updates retain the existing shell's explicit activation policy.
        if (!manifest.application && !previous.length) {
          await globalThis.clients.claim()
        }
        for (const key of previous.slice(0, -1)) {
          await caches.delete(key)
        }
      })())
    })
    globalThis.addEventListener('fetch', (event) => {
      const request = event.request
      const target = new URL(request.url)
      if (!manifest.application && request.method === 'POST' && target.href === url('receive-share')) {
        event.respondWith((async () => {
          const data = await request.formData()
          const files = data.getAll('files')
          if (Array.from(data.keys()).some((key) => !['files', 'title', 'text', 'url'].includes(key)) || files.some((file) => typeof file === 'string') || ['text', 'title', 'url'].some((key) => data.getAll(key).length > 1 || (data.has(key) && typeof data.get(key) !== 'string')) || files.length > 10 || files.reduce((sum, file) => sum + (file.size || 0), 0) > 16 * 1024 * 1024 ||
            ['title', 'text', 'url'].some((key) => String(data.get(key) || '').length > 60000)) {
            return new Response('分享内容过大', { status: 413 })
          }
          const cache = await caches.open('tbox-incoming-share-v1')
          const previous = await cache.keys()
          for (const entry of previous) {
            const item = await cache.match(entry)
            if (Date.now() - Number(item?.headers.get('x-received')) > 600000) {
              await cache.delete(entry)
            }
          }
          if ((await cache.keys()).length >= 8) {
            return new Response('请先处理待接收的分享', { status: 429 })
          }
          const id = crypto.randomUUID()
          await cache.put(url('__incoming/' + id), new Response(data, { headers: { 'x-received': String(Date.now()) } }))
          return Response.redirect(url('#receive-share=' + id), 303)
        })())
        return
      }
      if (request.method !== 'GET' || target.origin !== scope.origin) {
        return
      }
      const path = target.pathname.slice(scope.pathname.length)
      const file = manifest.files.find((file) => file.path === path || (!path && file.path === 'index.html'))
      if (!target.pathname.startsWith(scope.pathname)) {
        return
      }
      if (!file) {
        // A waiting shell worker may have fully verified a newer hashed bundle while this page
        // is still controlled by the previous worker. Never let this version boundary break offline refresh.
        if (!manifest.application && /^assets\/[\w.@/-]+$/.test(path) && !path.split('/').includes('..')) {
          event.respondWith((async () => {
            for (const key of (await caches.keys()).filter((key) => key.startsWith(prefix)).reverse()) {
              const completed = await caches.open(key)
              if (await completed.match(shellMarker)) {
                const cached = await completed.match(url(path))
                if (cached) {
                  return cached
                }
              }
            }
            return fetch(request)
          })())
        }
        return
      }
      const key = url(path || 'index.html')
      event.respondWith((async () => {
        const cache = await caches.open(name)
        // Launch the installed shell immediately. The running UI checks web-version.json separately.
        if (!manifest.application && file.path === 'index.html') {
          return await cache.match(key) || fetch(request)
        }
        if (request.mode === 'navigate' && !manifest.application) {
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), 2000)
          try {
            const response = await fetch(request, { signal: controller.signal })
            return response.ok ? response : await cache.match(key) || response
          } catch {
            return await cache.match(key) || Response.error()
          } finally {
            clearTimeout(timer)
          }
        }
        if (!manifest.application) {
          return await cache.match(key) || fetch(request)
        }
        const prepared = await caches.open(packageName)
        const refreshing = request.cache === 'reload' && request.destination === ''
        const cached = !refreshing && (await cache.match(key) || (await prepared.match(marker) && await prepared.match(key)))
        try {
          let response = cached || await fetch(request, { credentials: 'omit', redirect: 'error' })
          if (!response.ok || response.type === 'opaque') {
            return Response.error()
          }
          const valid = async (item) => {
            const bytes = await item.clone().arrayBuffer()
            const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((byte) => byte.toString(16).padStart(2, '0')).join('')
            return digest === file.sha256
          }
          if (!await valid(response)) {
            // A corrupt bootstrap must not prevent the installer from repairing itself.
            if (!cached || !['tbox-maintenance.html', 'tbox-resource.js'].includes(path)) {
              return Response.error()
            }
            response = await fetch(request, { credentials: 'omit', redirect: 'error', cache: 'reload' })
            if (!response.ok || !await valid(response)) {
              return Response.error()
            }
          }
          if (!cached && !refreshing) {
            await cache.put(key, response.clone())
          }
          return response
        } catch {
          return Response.error()
        }
      })())
    })
  }
  return `(${worker.toString()})(${JSON.stringify(manifest)});\n`
}
