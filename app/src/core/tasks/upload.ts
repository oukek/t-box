import type { ApplicationFile } from '@t-box/app-contracts'
import type { Recipe } from './journal'
import type { Owner, TaskRunner } from './queue'
import { uploadApplicationFile } from '../app-runtime/files'
import { request, RequestError } from '../network'
import { ErrorCode } from './error-codes'
import { leaseHeaders } from './transfers'

type Upload = Extract<Recipe, { kind: 'upload' }>
interface Cursor { offset: number, file?: ApplicationFile }
const partSize = 512 * 1024

export async function digest(file: Blob) {
  const bytes = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
}

function endpoint(owner: Owner, recipe: Upload) {
  const hash = Array.from(atob(recipe.digest!), (c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('')
  return `/applications/${encodeURIComponent(owner.appId)}/file-uploads/${encodeURIComponent(recipe.claim?.lease?.id ?? recipe.key)}?generation=${owner.generation}&size=${recipe.size}&digest=${hash}${recipe.claim?.lease ? '&shared=1' : ''}`
}

export async function discardUpload(owner: Owner, name: string, recipe: Upload) {
  if (!recipe.claim?.lease && recipe.digest && recipe.mode === 'parts') {
    await request(endpoint(owner, recipe), { method: 'DELETE', headers: { 'X-File-Name': encodeURIComponent(name) } })
  }
}

export async function prepareUpload(recipe: Upload, file: File, signal: AbortSignal) {
  if (recipe.bytes || !crypto.subtle || recipe.mode === 'legacy') {
    return
  }
  const bytes = await file.arrayBuffer()
  signal.throwIfAborted()
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  signal.throwIfAborted()
  recipe.digest = btoa(String.fromCharCode(...new Uint8Array(hash)))
  recipe.bytes = bytes
  recipe.mime = file.type
}

export function uploadRunner(owner: Owner, recipe: Upload, file: File, checkpoint: () => Promise<void>): TaskRunner['run'] {
  return async (signal, report) => {
    report('准备上传', 0)
    signal.throwIfAborted()
    const headers = { ...leaseHeaders(recipe), 'X-File-Name': encodeURIComponent(file.name) }
    let cursor: Cursor | undefined
    if (recipe.digest && recipe.mode !== 'legacy') {
      try {
        cursor = (await request<{ data: Cursor }>(endpoint(owner, recipe), { signal, headers })).data
      } catch (error) {
        // Only negotiate down before any part has been attempted.
        if (recipe.claim?.lease || recipe.mode || !(error instanceof RequestError) || ![404, 405].includes(error.status)) {
          throw error
        }
      }
    }
    signal.throwIfAborted()
    if (!cursor) {
      recipe.mode = 'legacy'
      delete recipe.bytes
      await checkpoint()
      signal.throwIfAborted()
      const result = await uploadApplicationFile(owner.appId, file, signal, (loaded) => {
        report('整份上传 · 中断需重传', loaded / file.size * 100)
      }, recipe.key)
      return { result, file }
    }
    if (recipe.mode !== 'parts') {
      recipe.mode = 'parts'
      await checkpoint()
    }
    let resets = 0
    for (;;) {
      signal.throwIfAborted()
      const { offset, file: result }: Cursor = cursor
      if (result && offset === file.size && result.size === file.size && result.id) {
        return { result, file }
      }
      if (!Number.isSafeInteger(offset) || offset < 0 || offset >= file.size || offset % partSize || result) {
        throw ErrorCode.UPLOAD_OFFSET_MISMATCH()
      }
      report(offset ? '继续上传' : '上传中', offset / file.size * 100)
      const response: { data: Cursor } = await request<{ data: Cursor }>(endpoint(owner, recipe) + '&offset=' + offset, {
        signal,
        method: 'POST',
        body: file.slice(offset, offset + partSize),
        headers: { ...headers, 'Content-Type': 'application/octet-stream' },
        timeoutMs: 60000,
        progress: (loaded) => report('上传中', (offset + loaded) / file.size * 100),
      })
      cursor = response.data
      if (cursor.offset <= offset && ++resets > 1) {
        throw ErrorCode.UPLOAD_PROGRESS_LOST()
      }
    }
  }
}
