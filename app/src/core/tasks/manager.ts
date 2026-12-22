import type { ApplicationContext, HostMethod } from '@t-box/app-contracts'
import type { ClientApplicationModule } from '@t-box/app-shell-sdk'
import type { Recipe, SavedTask } from './journal'
import type { Owner, TaskRow } from './queue'
import { APPLICATION_FILE_MAX_BYTES } from '@t-box/app-contracts'
import { SdkErrorCode } from '@t-box/app-sdk'
import { ref, shallowRef, watch } from 'vue'
import { applicationModules } from '../../applications/registry'
import { appCatalog } from '../app-runtime/catalogState'
import { readApplicationFile } from '../app-runtime/files'
import { selectLocalFiles } from '../app-runtime/fileSelection'
import { presentFileAction } from '../app-runtime/workspacePanel'
import { createRequestId } from '../identifiers'
import { openApplication } from '../navigation'
import { request } from '../network'
import { identity } from '../session'
import { ErrorCode } from './error-codes'
import { exclusiveTask } from './exclusive'
import { journal, recordTask, recoverRow } from './journal'
import { ProcessingSync } from './processing'
import { sameOwner, snapshot, TaskQueue } from './queue'
import { makeRunner } from './runners'
import { heartbeat, transferRequest } from './transfers'
import { digest, discardUpload } from './upload'

export function currentTaskOwner(owner: Owner) {
  return appCatalog.verifiedAccount === identity.user?.id && installed(owner)
}

function installed(owner: Owner) {
  const entry = appCatalog.entries.find((item) => item.release.appId === owner.appId)
  const release = entry?.installedRelease ?? entry?.release
  const row = entry?.installation
  return !!identity.user && !entry?.localOnly && entry?.localBinding?.subject === owner.subject && row?.status === 'active' && row.releaseId === owner.releaseId && row.generation === owner.generation &&
    !!release?.permissions.every((permission) => row.grants.includes(permission))
}

async function authorize(owner: Owner, signal: AbortSignal, recipe?: Recipe) {
  signal.throwIfAborted()
  const { data } = await request<{ data: ApplicationContext }>(`/applications/${owner.appId}/context?platform=${owner.platform}`, { signal })
  signal.throwIfAborted()
  if (!sameOwner(owner, data) || !installed(owner)) {
    throw SdkErrorCode.APP_RUNTIME_EXPIRED()
  }
  if (recipe?.claim) {
    if (recipe.claim.name && (recipe.kind === 'download' || (recipe.kind === 'upload' && recipe.digest && recipe.mode !== 'legacy'))) {
      const state = await transferRequest(owner, recipe, signal)
      if (!installed(owner)) {
        throw SdkErrorCode.APP_RUNTIME_EXPIRED()
      }
      recipe.claim.lease = state
      if (state.acquired) {
        return { stop: heartbeat(owner, recipe, signal) }
      }
      if (state.status === 'running') {
        return { waiting: state.progress }
      }
      if (state.status === 'completed' && state.file) {
        return { result: state.file }
      }
      return false
    }
    const { appId, releaseId, platform, generation } = owner
    const result = await request<{ data: { acquired: boolean } }>(`/applications/${appId}/task-claims`, {
      method: 'POST',
      signal,
      body: JSON.stringify({ ...recipe.claim, kind: recipe.kind, releaseId, generation, platform }),
    })
    signal.throwIfAborted()
    if (!installed(owner) || typeof result.data?.acquired !== 'boolean') {
      throw SdkErrorCode.APP_RUNTIME_EXPIRED()
    }
    return result.data.acquired
  }
}

export const completedTask = shallowRef<TaskRow>()
export const storageWarning = ref(false)
function storageFailed() {
  storageWarning.value = true
}

let processing: ProcessingSync
export const tasks = new TaskQueue(authorize, (row, removed) => {
  if (row.status === 'cancelled' && !removed && row.recipe?.claim?.lease?.acquired) {
    void transferRequest(row.owner, row.recipe, undefined, 'cancel').catch(() => { /* Offline cancellation only stops this device. */ })
  } else if (row.status === 'cancelled' && !removed && row.recipe?.kind === 'upload') {
    void discardUpload(row.owner, row.title, row.recipe).catch(() => { /* Server expires abandoned parts. */ })
  }
  if (removed) {
    if (row.server) {
      processing.hide(row.id)
    }
    if (completedTask.value === row) {
      completedTask.value = undefined
    }
    void journal.remove(row.id).catch(storageFailed)
    return
  }
  if (row.status === 'completed') {
    completedTask.value = row
  }
  if (identity.user) {
    const record = recordTask(identity.user.id, row)
    if (record) {
      return journal.save(record).then(() => {
        row.persisted = true
      }, async () => {
        storageFailed()
        if (record.recipe.kind === 'upload' && record.recipe.bytes && tasks.rows.includes(row) && record.status === row.status && identity.user?.id === record.account) {
          delete record.recipe.bytes
          await journal.save(record).catch(storageFailed)
        }
      })
    }
  }
}, exclusiveTask)

processing = new ProcessingSync(tasks, installed, (row) => {
  completedTask.value = row
})
export function cancelTask(row: TaskRow) {
  if (!row.server) {
    return tasks.cancel(row)
  }
  return processing.cancel(row).catch(() => {
    if (!row.controller.signal.aborted) {
      row.stage = '未确认取消，等待同步'
    }
  })
}

watch([() => appCatalog.verifiedAccount, () => appCatalog.revision, () => identity.token], ([account], _, cleanup) => {
  const platform = window.Capacitor?.isNativePlatform?.() ? window.Capacitor.getPlatform?.() : 'web'
  if (!account || identity.user?.id !== account || (platform !== 'web' && platform !== 'android')) {
    return
  }
  const subscriptions: (() => Promise<void>)[] = []
  for (const module of applicationModules) {
    const providers = module.sdk?.backgroundTasks
    if (!providers) {
      continue
    }
    const appId = module.manifest.id
    const entry = appCatalog.entries.find((item) => item.release.appId === appId)
    if (!entry?.installation || !entry.localBinding) {
      continue
    }
    const { generation, releaseId } = entry.installation
    const owner: Owner = { appId, generation, releaseId, platform, subject: entry.localBinding.subject }
    if (installed(owner)) {
      subscriptions.push(() => processing.refresh(owner, providers))
    }
  }
  if (!subscriptions.length) {
    return
  }
  let disposed = false
  let timer: ReturnType<typeof setTimeout>
  let busy = false
  async function sync() {
    if (busy || disposed) {
      return
    }
    busy = true
    clearTimeout(timer)
    if (navigator.onLine && !document.hidden) {
      await Promise.allSettled(subscriptions.map((refresh) => refresh()))
    }
    busy = false
    if (!disposed) {
      timer = setTimeout(sync, tasks.rows.some((r) => r.server && r.status === 'running') ? 2500 : 15000)
    }
  }
  const stop = watch(() => tasks.rows.filter((r) => r.server && r.status === 'running').length, (count, previous) => {
    if (count > previous) {
      void sync()
    }
  })
  window.addEventListener('online', sync)
  document.addEventListener('visibilitychange', sync)
  cleanup(() => {
    disposed = true
    stop()
    clearTimeout(timer)
    window.removeEventListener('online', sync)
    document.removeEventListener('visibilitychange', sync)
  })
  void sync()
}, { immediate: true })

function resumeTransfers() {
  if (navigator.onLine) {
    tasks.reconnect()
  }
}
window.addEventListener('online', resumeTransfers)
window.addEventListener('pageshow', resumeTransfers)
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    resumeTransfers()
  }
})

let epoch = 0
watch([() => identity.token, () => identity.user?.id], (_, [, previous]) => {
  epoch++
  for (const row of [...tasks.rows]) {
    tasks.remove(row)
  }
  processing.reset()
  if (previous) {
    void journal.clear(previous).catch(storageFailed)
  }
}, { flush: 'sync' })
watch(() => appCatalog.revision, () => {
  for (const row of [...tasks.rows]) {
    if (!installed(row.owner)) {
      tasks.remove(row)
    }
  }
}, { flush: 'sync' })

watch(() => appCatalog.verifiedAccount, async (account) => {
  if (!account || account !== identity.user?.id) {
    return
  }
  const current = epoch
  const records = await journal.resume(account).catch(storageFailed)
  if (!records || current !== epoch || account !== appCatalog.verifiedAccount) {
    return
  }
  for (const record of records.sort((a, b) => b.created - a.created)) {
    try {
      const row = restoreTask(record)
      if (row) {
        tasks.restore(row)
        continue
      }
    } catch { /* An invalid record must not block other applications. */ }
    void journal.remove(record.id).catch(storageFailed)
  }
}, { immediate: true })

function restoreTask(record: SavedTask): TaskRow | undefined {
  const { owner, recipe, kind, title, id } = record
  const platform = window.Capacitor?.isNativePlatform?.() ? window.Capacitor.getPlatform?.() : 'web'
  if (owner.platform !== platform || !installed(owner) || kind !== recipe.kind || !/^[a-f0-9-]{36}$/i.test(id) || typeof title !== 'string') {
    return
  }
  const sdk = applicationModules.find((module) => module.manifest.id === owner.appId)?.sdk
  const runner = makeRunner(tasks, owner, title, recipe, sdk)
  const row = recoverRow(record, runner)
  if (recipe.kind === 'processing') {
    row.resultParams = sdk?.backgroundTasks?.[recipe.name]?.resultParams
  }
  return row
}

export function observeTasks(owner: Owner, notify: (items: ReturnType<typeof snapshot>[]) => void) {
  return watch(() => tasks.rows.filter((row) => sameOwner(row.owner, owner)).map((row) => snapshot(row)), notify)
}

export function taskMethods(sdk: ClientApplicationModule['sdk'], platform: string) {
  return [
    'tasks.list',
    'tasks.get',
    'tasks.cancel',
    'tasks.retry',
    'tasks.submitOnce',
    'tasks.upload',
    'tasks.download',
    ...(sdk?.backgroundTasks && platform !== 'ios' ? ['tasks.start' as const] : []),
  ] as const
}

export function taskRequest(context: ApplicationContext, sdk: ClientApplicationModule['sdk'], method: HostMethod, args: Record<string, unknown>) {
  const { appId, releaseId, generation, subject, platform } = context
  const owner = { appId, releaseId, generation, subject, platform }
  if (!installed(owner)) {
    throw SdkErrorCode.APP_RUNTIME_EXPIRED()
  }
  if (method === 'tasks.list') {
    return tasks.rows.filter((row) => sameOwner(row.owner, owner)).map((row) => snapshot(row))
  }
  if (['tasks.get', 'tasks.cancel', 'tasks.retry'].includes(method)) {
    const row = tasks.rows.find((item) => item.id === args.id && sameOwner(item.owner, owner))
    if (!row) {
      throw SdkErrorCode.INVALID_ARGUMENTS('任务已失效或已清理')
    }
    if (method === 'tasks.cancel') {
      return cancelTask(row)
    }
    if (method === 'tasks.retry') {
      return tasks.retry(row)
    }
    return snapshot(row, true)
  }
  let claim: Recipe['claim']
  if (method === 'tasks.submitOnce') {
    const { operationId, kind } = args
    if (typeof operationId !== 'string' || !/^[a-z0-9][\w.:-]{0,159}$/i.test(operationId) ||
      (kind !== 'upload' && kind !== 'download' && kind !== 'processing')) {
      throw SdkErrorCode.INVALID_ARGUMENTS('请提供有效的任务标识')
    }
    if (kind === 'processing' && platform === 'ios') {
      throw SdkErrorCode.PERMISSION_DENIED()
    }
    method = kind === 'processing' ? 'tasks.start' : kind === 'upload' ? 'tasks.upload' : 'tasks.download'
    claim = { operationId, owner: createRequestId() }
  }
  const key = createRequestId()
  if (method === 'tasks.start') {
    const providers = sdk?.backgroundTasks
    const provider = providers && typeof args.name === 'string' && Object.hasOwn(providers, args.name) && providers[args.name]
    if (!provider || !context.capabilities.includes('api.invoke') || !context.permissions.includes(`${appId}.${provider.method}`)) {
      throw SdkErrorCode.PERMISSION_DENIED()
    }
    if (platform === 'ios') {
      throw SdkErrorCode.PERMISSION_DENIED()
    }
    if (tasks.rows.length >= 20 || tasks.rows.filter((item) => item.owner.appId === appId).length >= 10) {
      throw SdkErrorCode.DEVICE_BUSY('任务列表已满，请先清理已结束的任务')
    }
    return processing.submit(owner, providers, String(args.name), args.input, claim?.operationId)
  }
  if (!context.permissions.includes('files')) {
    throw SdkErrorCode.PERMISSION_DENIED()
  }
  const upload = method === 'tasks.upload'
  const { file, fileId } = args
  if (upload && (!(file instanceof File) || !file.size || file.size > APPLICATION_FILE_MAX_BYTES)) {
    throw SdkErrorCode.FILE_SIZE()
  }
  const name = file instanceof File && upload ? file.name : args.name
  if (typeof name !== 'string' || !name.trim() || name.length > 200 || /[\\/\0]/.test(name) || (!upload && (typeof fileId !== 'string' || !/^[a-f0-9-]{36}$/i.test(fileId)))) {
    throw SdkErrorCode.INVALID_ARGUMENTS()
  }
  if (claim) {
    claim.name = name
  }
  const recipe: Recipe = upload && file instanceof File ? { kind: 'upload', claim, size: file.size, key } : { kind: 'download', claim, fileId: String(fileId) }
  return tasks.add(makeRunner(tasks, owner, name, recipe, sdk, file instanceof File ? file : undefined)!)
}

export async function reselectUpload(row: TaskRow) {
  const { recipe, controller } = row
  if (recipe?.kind !== 'upload' || row.status !== 'failed' || row.run) {
    return
  }
  const [file] = await selectLocalFiles({ source: 'files' }, controller.signal, true)
  if (!file) {
    return
  }
  if (file.name !== row.title || file.size !== recipe.size || (recipe.digest && await digest(file) !== recipe.digest)) {
    throw ErrorCode.UPLOAD_FILE_MISMATCH()
  }
  controller.signal.throwIfAborted()
  const runner = makeRunner(tasks, row.owner, row.title, recipe, undefined, file)
  row.run = runner?.run
  row.prepare = runner?.prepare
  tasks.retry(row)
}

export async function openTask(row: TaskRow) {
  const { signal } = row.controller
  await authorize(row.owner, signal)
  signal.throwIfAborted()
  if (!row.file && row.kind !== 'processing') {
    const content = await readApplicationFile(row.owner.appId, (row.result as { id: string }).id, signal)
    signal.throwIfAborted()
    row.file = new File([Uint8Array.from(atob(content.base64), (char) => char.charCodeAt(0))], content.file.name, { type: content.file.mimeType })
  }
  if (row.file) {
    const app = appCatalog.entries.find((entry) => entry.release.appId === row.owner.appId)
    await presentFileAction('files.present', { action: 'preview', file: row.file }, app?.release.manifest.name ?? row.owner.appId, signal, () => signal.throwIfAborted())
  } else if (row.resultParams) {
    await openApplication({ appId: row.owner.appId, params: row.resultParams(row.id) })
  }
}
