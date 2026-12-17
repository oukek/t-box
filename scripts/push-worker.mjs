// Only the host worker receives push. Ignore arbitrary links and message text.
export function hostPushWorker() {
  const valid = (id) => typeof id === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)
  globalThis.addEventListener('push', (event) => {
    let id
    try {
      id = event.data?.json()?.arkInbox
    } catch {
      return
    }
    if (!valid(id)) {
      return
    }
    event.waitUntil(globalThis.registration.showNotification('方舟', {
      body: '你有一条新通知',
      tag: 'ark-' + id,
      data: { arkInbox: id },
      renotify: false,
    }))
  })
  globalThis.addEventListener('notificationclick', (event) => {
    const id = event.notification.data?.arkInbox
    if (!valid(id)) {
      return
    }
    event.notification.close()
    event.waitUntil((async () => {
      const scope = new URL(globalThis.registration.scope)
      const windows = await globalThis.clients.matchAll({ type: 'window' })
      const host = windows.find((client) => {
        const url = new URL(client.url)
        return client.frameType === 'top-level' && url.origin === scope.origin && [scope.pathname, scope.pathname + 'index.html'].includes(url.pathname)
      })
      if (host) {
        await host.focus()
        host.postMessage({ arkInbox: id })
      } else {
        scope.searchParams.set('arkInbox', id)
        await globalThis.clients.openWindow(scope.href)
      }
    })())
  })
}
