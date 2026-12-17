export const shareLifetime = 600_000
const cacheName = 'tbox-incoming-share-v1'

export function shareDeadline(received: number, now = Date.now()) {
  return Number.isFinite(received) && received > 0 && received <= now ? received + shareLifetime : 0
}

/** Touch only temporary packets owned by the share target, never user files or offline apps. */
export async function sweepShareCache() {
  if (!('caches' in globalThis) || !await caches.has(cacheName)) {
    return []
  }
  const cache = await caches.open(cacheName)
  const pending = []
  for (const key of await cache.keys()) {
    const url = new URL(key.url)
    const match = /^\/__incoming\/([a-f0-9-]{36})$/i.exec(url.pathname)
    if (url.origin !== location.origin || !match) {
      continue
    }
    const response = await cache.match(key)
    if (!response) {
      continue
    }
    const now = Date.now()
    const expiresAt = shareDeadline(Number(response.headers.get('x-received')), now)
    if (expiresAt <= now) {
      await cache.delete(key)
      continue
    }
    pending.push({ id: match[1]!, expiresAt, response, discard: () => cache.delete(key) })
  }
  return pending
}
