import { ErrorCode } from '../error-codes.js'
import { createRequestId } from '../runtime'
import { request } from '../sdk'

/** A selected file owns one upload key and one private resource across retries. */
export function receiptImage(file: File, shareId?: string) {
  const preview = URL.createObjectURL(file)
  const uploadKey = createRequestId()
  let resourceId = ''
  async function upload(book: string, signal: AbortSignal) {
    if (resourceId) {
      return resourceId
    }
    const root = '/ledgers/' + encodeURIComponent(book)
    await request(root + '/recognition-access', { signal })
    signal.throwIfAborted()
    const base64 = await encode(preview, signal)
    const name = file.name.replace(/\.[^.]+$/, '').slice(0, 196) + '.jpg'
    const { data } = await request<{ data: { id: string } }>(root + '/attachment-resources', {
      method: 'POST',
      body: JSON.stringify({ name, base64, purpose: 'recognition' }),
      headers: { 'Idempotency-Key': uploadKey },
      signal,
    })
    signal.throwIfAborted()
    resourceId = data.id
    return resourceId
  }
  return { file, shareId, preview, upload, dispose: () => URL.revokeObjectURL(preview) }
}

async function encode(source: string, signal: AbortSignal) {
  try {
    const image = new Image()
    image.src = source
    await image.decode()
    signal.throwIfAborted()
    if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth * image.naturalHeight > 40_000_000) {
      throw ErrorCode.INTERNAL_IMAGE_READ_FAILED('图片尺寸过大，请裁剪到交易凭证区域')
    }
    const scale = Math.min(1, 2400 / Math.max(image.naturalWidth, image.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(image.naturalWidth * scale)
    canvas.height = Math.round(image.naturalHeight * scale)
    const context = canvas.getContext('2d')
    if (!context) {
      throw ErrorCode.INTERNAL_IMAGE_READ_FAILED()
    }
    context.fillStyle = '#fff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    const encoded = canvas.toDataURL('image/jpeg', 0.88).split(',')[1]
    if (!encoded) {
      throw ErrorCode.INTERNAL_IMAGE_READ_FAILED()
    }
    return encoded
  } catch {
    signal.throwIfAborted()
    throw ErrorCode.INTERNAL_IMAGE_READ_FAILED()
  }
}
