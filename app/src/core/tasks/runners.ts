import type { ApplicationFileContent } from '@t-box/app-contracts'
import type { ClientApplicationModule } from '@t-box/app-shell-sdk'
import type { Recipe } from './journal'
import type { Owner, TaskQueue, TaskRunner } from './queue'
import { SdkErrorCode } from '@t-box/app-sdk'
import { request } from '../network'
import { downloadRunner } from './download'
import { leaseHeaders, transferRequest } from './transfers'
import { prepareUpload, uploadRunner } from './upload'

export function makeRunner(queue: TaskQueue, owner: Owner, title: string, recipe: Recipe, sdk?: ClientApplicationModule['sdk'], file?: File): TaskRunner | undefined {
  const { appId, platform } = owner
  const common = { owner, title, recipe, kind: recipe.kind }
  if (recipe.kind === 'processing') {
    // Historical local records may be viewed but must never replay a paid call.
    const providers = sdk?.backgroundTasks
    const provider = providers && Object.hasOwn(providers, recipe.name) && providers[recipe.name]
    if (!provider || platform === 'ios') {
      throw SdkErrorCode.PERMISSION_DENIED()
    }
    return undefined
  }
  if (recipe.kind === 'download') {
    if (!/^[a-f0-9-]{36}$/i.test(recipe.fileId)) {
      throw SdkErrorCode.INVALID_ARGUMENTS()
    }
    const download = downloadRunner(recipe, async (offset, signal, progress) => {
      const { data } = await request<{ data: ApplicationFileContent }>(
        `/applications/${encodeURIComponent(appId)}/files/${recipe.fileId}?offset=${offset}`,
        { signal, headers: leaseHeaders(recipe), progress, timeoutMs: 60000 },
      )
      return data
    }, () => queue.checkpoint(recipe))
    return {
      ...common,
      async run(signal, report) {
        const result = await download(signal, report)
        if (recipe.claim?.lease) {
          const state = await transferRequest(owner, recipe, signal, 'complete')
          if (state.status !== 'completed') {
            throw SdkErrorCode.APP_RUNTIME_EXPIRED()
          }
        }
        return result
      },
    }
  }
  const source = file ?? (recipe.bytes instanceof ArrayBuffer && recipe.bytes.byteLength === recipe.size
    ? new File([recipe.bytes], title, { type: recipe.mime })
    : undefined)
  if (!source) {
    return
  }
  return {
    ...common,
    async prepare(signal) {
      await prepareUpload(recipe, source, signal)
      await queue.checkpoint(recipe)
    },
    run: uploadRunner(owner, recipe, source, () => queue.checkpoint(recipe)),
  }
}
