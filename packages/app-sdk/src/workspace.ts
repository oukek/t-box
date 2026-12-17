import type { ApplicationBridgeEvent, HostMethod } from '@t-box/app-contracts'

import { SdkErrorCode } from './error-codes.js'

export interface WorkspaceState {
  visibility: 'active' | 'inactive' | 'background'
  network: 'offline' | 'unknown' | 'reachable' | 'unreachable'
}
export interface Draft<T> { key: string, revision: string, value: T }
type Call = <T>(method: HostMethod, args: unknown) => Promise<T>

export function workspaceClient(call: Call, listen: (handler: (event: ApplicationBridgeEvent) => void) => () => void) {
  function subscribe(handler: (state: WorkspaceState) => void, onError?: (error: unknown) => void) {
    let active = true
    let received = false
    const stop = listen((event) => {
      if (event.name === 'runtime.state') {
        received = true
        handler(event.data as WorkspaceState)
      }
    })
    void call<WorkspaceState>('workspace.state', {}).then((state) => {
      if (active && !received) {
        handler(state)
      }
    }).catch((error) => active && onError?.(error))
    return () => {
      active = false
      stop()
    }
  }
  const list = <T>() => call<Draft<T>[]>('drafts.list', {})
  const remove = (key: string, revision: string) => call<boolean>('drafts.remove', { key, revision })
  const changes = new Set<() => void>()
  return {
    lifecycle: { subscribe },
    network: { subscribe, check: () => call<WorkspaceState>('workspace.check', {}) },
    drafts: {
      list,
      remove,
      async save<T>(key: string, value: T, previous: string | null) {
        const entry = await call<Draft<T>>('drafts.save', { key, value, previous })
        for (const handler of changes) {
          handler()
        }
        return entry
      },
      /** The business writer must use revision as an idempotency key. Failed drafts remain pending. */
      synchronize<T>(write: (draft: Draft<T>, signal: AbortSignal) => Promise<void>, onError: (error: unknown) => void) {
        const controller = new AbortController()
        const { signal } = controller
        let running = false
        let reachable = false
        let pending = false
        async function flush() {
          if (signal.aborted) {
            return
          }
          if (running) {
            pending = true
            return
          }
          running = true
          try {
            for (const draft of await list<T>()) {
              if (signal.aborted) {
                break
              }
              try {
                await write(draft, signal)
                if (!signal.aborted) {
                  await remove(draft.key, draft.revision)
                }
              } catch (error) {
                if (!signal.aborted) {
                  onError(error)
                }
              }
            }
          } catch (error) {
            if (!signal.aborted) {
              onError(error)
            }
          } finally {
            running = false
            if (pending && !signal.aborted) {
              pending = false
              void flush()
            }
          }
        }
        const changed = () => {
          if (reachable) {
            void flush()
          }
        }
        changes.add(changed)
        const unsubscribe = subscribe((state) => {
          const recovered = !reachable && state.network === 'reachable'
          reachable = state.network === 'reachable'
          if (recovered) {
            void flush()
          }
        }, onError)
        const endSession = listen((event) => {
          if (event.name === 'auth.changed' || event.name === 'runtime.closed') {
            stop()
          }
        })
        function stop() {
          controller.abort(SdkErrorCode.REQUEST_CANCELLED())
          changes.delete(changed)
          unsubscribe()
          endSession()
        }
        return { flush, stop }
      },
    },
  }
}

export async function processImage(file: Blob, options: { maxWidth?: number, maxHeight?: number, crop?: { x: number, y: number, width: number, height: number }, type?: 'image/png' | 'image/jpeg' | 'image/webp', quality?: number } = {}) {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  try {
    const { x, y, width, height } = options.crop ?? { x: 0, y: 0, width: bitmap.width, height: bitmap.height }
    const w = options.maxWidth ?? 4096
    const h = options.maxHeight ?? 4096
    if (![x, y, width, height, w, h].every(Number.isFinite) || Math.min(width, height, w, h) <= 0 || Math.min(x, y) < 0 || x + width > bitmap.width || y + height > bitmap.height) {
      throw SdkErrorCode.INVALID_ARGUMENTS('裁切范围或输出尺寸无效')
    }
    const scale = Math.min(1, w / width, h / height, 8192 / width, 8192 / height)
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    const context = canvas.getContext('2d')
    if (!context) {
      throw SdkErrorCode.REQUEST_FAILED('图片处理不可用')
    }
    if ((options.type ?? 'image/jpeg') === 'image/jpeg') {
      context.fillStyle = '#fff'
      context.fillRect(0, 0, canvas.width, canvas.height)
    }
    context.drawImage(bitmap, x, y, width, height, 0, 0, canvas.width, canvas.height)
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(SdkErrorCode.REQUEST_FAILED('图片编码失败')), options.type ?? 'image/jpeg', options.quality ?? 0.85))
  } finally {
    bitmap.close()
  }
}

export async function imageDataUrl(file: Blob, options: Parameters<typeof processImage>[1]) {
  const result = await processImage(file, options)
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(result)
  })
}
