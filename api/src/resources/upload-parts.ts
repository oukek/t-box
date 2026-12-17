import { createHash } from 'node:crypto'
import { APPLICATION_FILE_MAX_BYTES } from '@t-box/app-contracts'
import { parseId } from '@t-box/server-foundation/validation'
import { ErrorCode } from '../error-codes.js'

export const partSize = 512 * 1024
interface Pending {
  user: string
  chunks: Buffer[]
  offset: number
  expires: number
}

// Derive a stable resource ID, never a storage path. A lost final response can
// be reconciled against the committed grant even after the API restarts.
export function uploadIdentity(user: string, app: string, key: string, name: string, query: Record<string, string>, shared = false) {
  const { digest, generation, size } = query
  if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest) ||
    typeof generation !== 'string' || !/^[1-9]\d{0,14}$/.test(generation) ||
    typeof size !== 'string' || !/^[1-9]\d{0,7}$/.test(size) || Number(size) > APPLICATION_FILE_MAX_BYTES ||
    !name.trim() || name.length > 200 || /[\\/\0]/.test(name)) {
    throw ErrorCode.INVALID_UPLOAD()
  }
  const hash = createHash('sha256').update(JSON.stringify([user, app, generation, shared ? 'transfer:' + parseId(key) : parseId(key), digest, size, name])).digest('hex')
  const id = [hash.slice(0, 8), hash.slice(8, 12), '4' + hash.slice(13, 16), '8' + hash.slice(17, 20), hash.slice(20, 32)].join('-')
  return { id, user, digest, size: Number(size), generation: Number(generation) }
}

// Only uncommitted bytes are transient. After eviction clients renegotiate
// the offset. Never trust a client-supplied cursor or publish a partial file.
export class UploadParts {
  private pending = new Map<string, Pending>()

  sweep(now = Date.now()) {
    for (const [id, row] of this.pending) {
      if (row.expires <= now) {
        this.pending.delete(id)
      }
    }
  }

  cancel(id: string) {
    this.pending.delete(id)
  }

  offset(id: string) {
    this.sweep()
    return this.pending.get(id)?.offset ?? 0
  }

  append(meta: ReturnType<typeof uploadIdentity>, offset: number, bytes: Buffer) {
    const { id, size, digest, user } = meta
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= size || offset % partSize ||
      !Buffer.isBuffer(bytes) || bytes.length !== Math.min(partSize, size - offset)) {
      throw ErrorCode.INVALID_UPLOAD()
    }
    const current = this.offset(id)
    if (offset !== current) {
      return { offset: current }
    }
    const row = this.pending.get(id) ?? { user, chunks: [], offset: 0, expires: 0 }
    if (offset + bytes.length === size) {
      const content = Buffer.concat([...row.chunks, bytes])
      if (createHash('sha256').update(content).digest('hex') !== digest) {
        this.cancel(id)
        throw ErrorCode.INVALID_ARGUMENTS('文件校验失败，请重新上传')
      }
      return { offset: size, content }
    }
    if (!current && (this.pending.size >= 24 || [...this.pending.values()].filter((item) => item.user === user).length >= 4)) {
      throw ErrorCode.INVALID_ARGUMENTS('暂存的上传任务过多，请稍后重试')
    }
    row.chunks.push(Buffer.from(bytes))
    row.offset += bytes.length
    row.expires = Date.now() + 30 * 60_000
    this.pending.set(id, row)
    return { offset: row.offset }
  }
}
