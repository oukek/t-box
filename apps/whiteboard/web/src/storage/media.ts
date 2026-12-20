import type { AppClient } from '@t-box/app-sdk'
import type { Board } from '@t-box/whiteboard-contracts'
import { APPLICATION_FILE_MAX_BYTES } from '@t-box/app-sdk'
import { assetId, assetsOf, BoardError, fields, validateBoard } from '@t-box/whiteboard-contracts'

export interface Picture {
  mime: string
  data: string
}
export function unpackImage(source: string): Picture {
  const match = source.match(/^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/]+={0,2})$/)
  if (!match || match[2].length > 800000) {
    throw BoardError.BOARD_INVALID('图片不完整')
  }
  return { mime: match[1], data: match[2] }
}
export async function digestImage(source: string) {
  const { mime, data } = unpackImage(source)
  const raw = atob(data)
  const bytes = Uint8Array.from(raw, (x) => x.charCodeAt(0))
  if (mime === 'image/png' ? raw.slice(0, 8) !== '\x89PNG\r\n\x1A\n' : raw.slice(0, 3) !== '\xFF\xD8\xFF') {
    throw BoardError.BOARD_INVALID('图片内容与格式不符')
  }
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, '0')).join('')
}

export function loadImage(source: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(BoardError.BOARD_INVALID('图片加载失败'))
    img.src = source
  })
}
export async function normalizeImage(client: AppClient, file: Blob) {
  if (file.size > APPLICATION_FILE_MAX_BYTES) {
    throw BoardError.BOARD_LIMIT('图片不能超过 10 MB，请裁剪后重试')
  }
  const bytes = new Uint8Array(await file.slice(0, 16).arrayBuffer())
  const raw = String.fromCharCode(...bytes)
  if (
    !raw.startsWith('\x89PNG\r\n\x1A\n') &&
    !raw.startsWith('\xFF\xD8\xFF') &&
    !(raw.startsWith('RIFF') && raw.slice(8, 12) === 'WEBP')
  ) {
    throw BoardError.BOARD_INVALID('请使用 PNG、JPEG 或 WebP 图片')
  }
  let size = 2400
  for (let i = 0; i < 6; i++) {
    const source = await client.images.dataUrl(file, {
      type: i === 0 && raw.startsWith('\x89PNG') ? 'image/png' : 'image/jpeg',
      maxWidth: size,
      maxHeight: size,
      quality: 0.9,
    })
    if (source.length <= 800000) {
      const image = await loadImage(source)
      return { hash: await digestImage(source), source, w: image.naturalWidth, h: image.naturalHeight }
    }
    if (i) {
      size = Math.round(size * 0.72)
    }
  }
  throw BoardError.BOARD_LIMIT('这张图片太大，请裁剪后重试')
}

export async function unpackSource(raw: string) {
  if (raw.length > APPLICATION_FILE_MAX_BYTES) {
    throw BoardError.BOARD_LIMIT()
  }
  let input: unknown
  try {
    input = JSON.parse(raw)
  } catch {
    throw BoardError.BOARD_INVALID()
  }
  if (
    !fields(input, 'format board images') ||
    input.format !== 'arkboard-1' ||
    !input.images ||
    typeof input.images !== 'object' ||
    Array.isArray(input.images)
  ) {
    throw BoardError.BOARD_INVALID()
  }
  const board = validateBoard(input.board)
  const ids = assetsOf(board)
  const images: Record<string, string> = {}
  if (Object.keys(input.images).length !== ids.length) {
    throw BoardError.BOARD_INVALID()
  }
  for (const hash of ids) {
    const source = (input.images as Record<string, unknown>)[hash]
    if (!assetId(hash) || typeof source !== 'string' || (await digestImage(source)) !== hash) {
      throw BoardError.BOARD_INVALID('图片已损坏')
    }
    const img = await loadImage(source)
    if (img.width > 4096 || img.height > 4096) {
      throw BoardError.BOARD_LIMIT()
    }
    images[hash] = source
  }
  return { board, images }
}
export function packSource(doc: Board, images: Record<string, string>) {
  const files: Record<string, string> = {}
  for (const hash of assetsOf(doc)) {
    const src = images[hash]
    if (!src) {
      throw BoardError.BOARD_MISSING('部分图片尚未加载，请稍后重试')
    }
    files[hash] = src
  }
  const blob = new Blob([JSON.stringify({ format: 'arkboard-1', board: doc, images: files })], {
    type: 'application/octet-stream',
  })
  if (blob.size > APPLICATION_FILE_MAX_BYTES) {
    throw BoardError.BOARD_LIMIT('原稿超过 10 MB，请减少图片或分成多张画板导出')
  }
  return blob
}
