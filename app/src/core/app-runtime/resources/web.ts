import type { ApplicationPackage, PackageInspection, ResourceAdapter, ResourceLocation, ResourceProgress } from './contracts'
import { SdkErrorCode } from '@t-box/app-sdk'
import { ErrorCode } from '../../../error-codes'

const cacheName = 'tbox.verified-web-packages.v1'
const maxFile = 5 * 1024 * 1024
const maxPackage = 20 * 1024 * 1024
const invalid = () => ErrorCode.INTERNAL_APPLICATION_RESOURCES_FAILED('应用资源校验失败，请联网修复')
type Progress = (value: ResourceProgress) => void

async function sha(bytes: ArrayBuffer | Uint8Array<ArrayBuffer>) {
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('')
}

async function download(pkg: ApplicationPackage, path: string) {
  const response = await fetch(new URL(path, pkg.entryUrl), {
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(30000),
  })
  if (!response.ok || Number(response.headers.get('content-length')) > maxFile) {
    throw invalid()
  }
  return response.blob()
}

// The authenticated descriptor pins the manifest, including every executable byte.
// Never execute an installer or service worker supplied by an application.
async function verify(pkg: ApplicationPackage, stored?: FormData, progress?: Progress) {
  async function read(path: string) {
    const file = stored ? stored.get(path) : await download(pkg, path)
    if (!(file instanceof Blob) || file.size > maxFile) {
      throw invalid()
    }
    return file
  }
  const manifest = await read('artifact.json')
  const { protocol, appId, digest, files } = JSON.parse(await manifest.text())
  if (protocol !== 1 || appId !== pkg.appId || digest !== pkg.digest || !files?.['index.html'] ||
    await sha(new TextEncoder().encode(JSON.stringify(files))) !== pkg.digest) {
    throw invalid()
  }
  const paths = Object.keys(files)
  if (paths.length > 2000 || paths.some((path) => path.length > 240 || /[^\w./@-]/.test(path) ||
    path === 'artifact.json' || path.split('/').some((part) => !part || part === '.' || part === '..'))) {
    throw invalid()
  }
  const bundle = new Map<string, Blob>()
  let bytes = 0
  let cursor = 0
  await Promise.all(Array.from({ length: Math.min(4, paths.length) }, async () => {
    while (cursor < paths.length) {
      const path = paths[cursor++]
      const file = await read(path)
      bytes += file.size
      if (bytes > maxPackage || await sha(await file.arrayBuffer()) !== files[path]) {
        throw invalid()
      }
      bundle.set(path, file)
      progress?.({ completed: bundle.size, total: paths.length, bytes })
    }
  }))
  return { bundle, bytes, manifest }
}

async function storage() {
  try {
    return await caches.open(cacheName)
  } catch { /* Private browsing can forbid persistent caches. */ }
}

export class WebResourceAdapter implements ResourceAdapter {
  // A single cache record makes replacement atomic, even during a failed repair.
  private recent = new WeakMap<ApplicationPackage, WeakRef<Map<string, Blob>>>()

  async prepare(pkg: ApplicationPackage, progress?: Progress, repair = false): Promise<'ready' | 'unsupported'> {
    if (new URL(pkg.entryUrl).origin === location.origin) {
      throw ErrorCode.INTERNAL_APPLICATION_ORIGIN_REQUIRED()
    }
    const cache = await storage()
    const cached = !repair && await cache?.match(pkg.entryUrl).catch(() => undefined)
    if (cached) {
      try {
        const { bundle } = await verify(pkg, await cached.formData(), progress)
        this.recent.set(pkg, new WeakRef(bundle))
        return 'ready'
      } catch {
        if (!navigator.onLine) {
          throw invalid()
        }
      }
    }
    if (!navigator.onLine) {
      throw SdkErrorCode.NETWORK_REQUIRED('请联网打开一次以保存此版本的应用资源')
    }
    const { bundle, manifest } = await verify(pkg, undefined, progress)
    this.recent.set(pkg, new WeakRef(bundle))
    if (cache) {
      const record = new FormData()
      record.append('artifact.json', manifest)
      for (const [path, file] of bundle) {
        record.append(path, file)
      }
      try {
        await cache.put(pkg.entryUrl, new Response(record))
        return 'ready'
      } catch { /* A verified online launch is still possible without quota. */ }
    }
    return 'unsupported'
  }

  async inspect(pkg: ApplicationPackage): Promise<PackageInspection> {
    const cache = await storage()
    if (!cache) {
      return { state: 'unsupported' }
    }
    const cached = await cache.match(pkg.entryUrl)
    if (!cached) {
      return { state: 'missing' }
    }
    try {
      const { bytes } = await verify(pkg, await cached.formData())
      return { state: 'ready', bytes, redundant: 0 }
    } catch {
      return { state: 'damaged' }
    }
  }

  async remove(pkg: ApplicationPackage) {
    this.recent.delete(pkg)
    await (await caches.open(cacheName)).delete(pkg.entryUrl)
  }

  async open(pkg: ApplicationPackage, source: 'local' | 'network' = 'local'): Promise<ResourceLocation> {
    let bundle = this.recent.get(pkg)?.deref()
    if (!bundle) {
      const cached = source === 'local' && await (await storage())?.match(pkg.entryUrl)
      if (!cached && !navigator.onLine) {
        throw SdkErrorCode.NETWORK_REQUIRED()
      }
      bundle = (await verify(pkg, cached ? await cached.formData() : undefined)).bundle
    }
    return { entryUrl: pkg.entryUrl, origin: new URL(pkg.entryUrl).origin, source, bundle }
  }
}
