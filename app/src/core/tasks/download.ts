import type { ApplicationFileContent } from '@t-box/app-contracts'
import type { Recipe } from './journal'
import type { TaskRunner } from './queue'
import { APPLICATION_FILE_MAX_BYTES } from '@t-box/app-contracts'
import { ErrorCode } from './error-codes'

type Part = ApplicationFileContent & { offset?: number }

export function downloadRunner(
  recipe: Extract<Recipe, { kind: 'download' }>,
  read: (offset: number, signal: AbortSignal, progress: (bytes: number) => void) => Promise<Part>,
  checkpoint: () => void,
): TaskRunner['run'] {
  return async (signal, report) => {
    let prefix = recipe.prefix ?? ''
    for (;;) {
      signal.throwIfAborted()
      const offset = prefix.length / 4 * 3
      const percent = (bytes: number) => recipe.size ? bytes / recipe.size * 100 : undefined
      report(offset ? '继续下载' : '下载中', offset ? percent(offset) : 0)
      const part = await read(offset, signal, (bytes) => report('下载中 · ' + Math.ceil((offset + bytes * 0.75) / 1024) + ' KB', percent(offset + bytes * 0.75)))
      signal.throwIfAborted()
      // Previous servers ignore the query and return the complete file.
      if (part.offset === undefined) {
        prefix = ''
      } else if (part.offset !== offset) {
        throw ErrorCode.DOWNLOAD_OFFSET_MISMATCH()
      }
      const { file, base64 } = part
      if ((recipe.size && file.size !== recipe.size) || file.id !== recipe.fileId || !Number.isSafeInteger(file.size) || file.size <= 0 || file.size > APPLICATION_FILE_MAX_BYTES || !base64 || base64.length % 4) {
        throw ErrorCode.DOWNLOAD_INVALID_METADATA()
      }
      prefix += base64
      if (prefix.length >= Math.ceil(file.size / 3) * 4) {
        const bytes = Uint8Array.from(atob(prefix), (char) => char.charCodeAt(0))
        if (bytes.length !== file.size) {
          throw ErrorCode.DOWNLOAD_INCOMPLETE()
        }
        delete recipe.prefix
        return { result: file, file: new File([bytes], file.name, { type: file.mimeType }) }
      }
      if (part.offset === undefined || base64.includes('=')) {
        throw ErrorCode.DOWNLOAD_INCOMPLETE()
      }
      recipe.size = file.size
      recipe.prefix = prefix
      report('继续下载', prefix.length * 75 / file.size)
      checkpoint()
    }
  }
}
