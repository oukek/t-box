import type { MarketEntry, SharedAction } from '@t-box/app-contracts'
import { CALL_APPLICATION_ACTIONS_PERMISSION, matchesFileReceiverType, validSharedActionId } from '@t-box/app-contracts'
import { SdkErrorCode } from '@t-box/app-sdk'
import { shallowRef, watch } from 'vue'
import { parseOpenWithUrl } from './linkReceiver'
import { matchReceiver } from './receiverRegistry'
import { shareLifetime } from './shareCache'

interface ReceiverChoice {
  target?: ShareTarget
  appId: string
  remember: boolean
}

export interface Incoming {
  id: string
  text: string
  files: File[]
  expiresAt?: number
  discard(): Promise<unknown>
  openWith?: true
  url?: string
  action?: SharedAction
  sourceAppId?: string
  target?: ShareTarget
  windowKey?: string
  selectReceiver?(choice: ReceiverChoice): void
}

interface ShareTarget {
  registration?: object
  windowKey?: string
  appId: string
  releaseId: string
  generation: number
}

export const incomingShare = shallowRef<Incoming>()
let assigned: { target: ShareTarget, owner?: string, value: Incoming } | undefined

// Keep the original deadline through selection, launch failures and receiver retries.
let expiration: ReturnType<typeof setTimeout> | undefined
watch(incomingShare, (share) => {
  if (!share) {
    return
  }
  const now = Date.now()
  share.expiresAt = share.expiresAt === undefined ? now + shareLifetime : Number.isFinite(share.expiresAt) ? Math.min(share.expiresAt, now + shareLifetime) : 0
  clearTimeout(expiration)
  expiration = setTimeout(expireShares, Math.max(0, share.expiresAt - now))
  expiration.unref?.()
}, { flush: 'sync' })

export function expireShares(now = Date.now()) {
  const current = incomingShare.value
  if (current?.expiresAt !== undefined && current.expiresAt <= now) {
    incomingShare.value = undefined
    void current.discard().catch(() => {})
  }
  if (assigned?.value.expiresAt !== undefined && assigned.value.expiresAt <= now) {
    clearAssignedShare()
  }
}

function matchesTarget(target: ShareTarget, actual: ShareTarget | undefined) {
  return actual?.appId === target.appId && actual.releaseId === target.releaseId && actual.generation === target.generation && (!target.registration || target.registration === actual.registration)
}

export function shareTarget(entry: MarketEntry | undefined, share: Incoming): ShareTarget | undefined {
  if (share.expiresAt !== undefined && share.expiresAt <= Date.now()) {
    return
  }
  const installation = entry?.installation
  const release = entry?.installedRelease ?? entry?.release
  if ((!share.text && !share.url && !share.action && !share.files.length) || entry?.localOnly || !installation || installation.status !== 'active' || release?.releaseId !== installation.releaseId || release.appId !== installation.appId) {
    return
  }
  const receiver = matchReceiver(release, installation.generation, share)
  if (!receiver || share.sourceAppId === installation.appId) {
    return
  }
  const target: ShareTarget = { ...receiver, appId: installation.appId, releaseId: installation.releaseId, generation: installation.generation }
  if (share.target && !matchesTarget(share.target, target)) {
    return
  }
  const allowed = (permission: string) => release.permissions.includes(permission) && installation.grants.includes(permission)
  if ((!share.action || allowed('shares.receive.actions')) && (!share.url || allowed('shares.receive.links')) && (!share.text || allowed('shares.receive.text')) && share.files.every((file) =>
    (allowed('shares.receive.files') || (file.type.startsWith('image/') && allowed('shares.receive.images'))) &&
    (!release.receiveFileTypes || matchesFileReceiverType(release.receiveFileTypes, file)))) {
    return target
  }
}

export function chooseLinkReceiver(value: unknown, signal: AbortSignal) {
  return chooseReceiver({ url: value }, signal)
}

function parseContent(input: Record<string, unknown>): Pick<Incoming, 'files' | 'url' | 'action'> {
  if (Object.keys(input).length === 1) {
    if ('url' in input) {
      return { url: parseOpenWithUrl(input.url), files: [] }
    }
    const file = input.file
    if (file instanceof File && file.name && !/[\\/\0]/.test(file.name)) {
      validateTransferFiles([file])
      // Strip expando properties and directory metadata before crossing the app boundary.
      return { files: [new File([file], file.name, { type: file.type, lastModified: file.lastModified })] }
    }
    const action = input.action as Partial<SharedAction> | undefined
    if (action && validSharedActionId(action.id) && Object.keys(action).length === 2 && action.params &&
      Object.getPrototypeOf(action.params) === Object.prototype && Object.keys(action.params).length <= 16 &&
      Object.entries(action.params).every(([key, value]) => /^[a-z][\w-]{0,63}$/i.test(key) && typeof value === 'string') &&
      JSON.stringify(action.params).length <= 4096) {
      return { action: { id: action.id, params: { ...action.params } }, files: [] }
    }
  }
  throw SdkErrorCode.INVALID_ARGUMENTS('请选择单个文件、网页链接或有效的应用动作')
}

export function chooseReceiver(input: Record<string, unknown>, signal: AbortSignal, sourceAppId?: string) {
  expireShares()
  const content = parseContent(input)
  signal.throwIfAborted()
  if (incomingShare.value || assigned) {
    throw SdkErrorCode.DEVICE_BUSY('请先处理待接收的内容')
  }
  const id = crypto.randomUUID()
  const selection = new Promise<ReceiverChoice | undefined>((resolve) => {
    function finish(choice?: ReceiverChoice) {
      signal.removeEventListener('abort', cancel)
      resolve(choice)
    }
    function cancel() {
      if (incomingShare.value?.id === id) {
        incomingShare.value = undefined
      }
      finish()
    }
    const discard = async () => {
      cancel()
    }
    signal.addEventListener('abort', cancel, { once: true })
    incomingShare.value = { id, text: '', ...content, sourceAppId, openWith: true, discard, selectReceiver: finish }
  })
  return { id, selection }
}

export function cancelReceiverChoice(id: string) {
  if (incomingShare.value?.id === id) {
    void dismissIncoming()
  }
}

export function chooseFileReceiver(file: File) {
  chooseFilesReceiver([file])
}

export function chooseFilesReceiver(files: readonly File[], target?: ShareTarget, windowKey?: string) {
  expireShares()
  if (incomingShare.value || assigned) {
    throw SdkErrorCode.DEVICE_BUSY('请先处理待接收的文件')
  }
  validateTransferFiles(files)
  incomingShare.value = { id: crypto.randomUUID(), text: '', files: [...files], discard: async () => {}, openWith: true, target, windowKey }
}

export function validateTransferFiles(files: readonly File[]) {
  if (!files.length || files.length > 10 || files.reduce((total, file) => total + file.size, 0) > 16 * 1024 * 1024) {
    throw SdkErrorCode.INVALID_ARGUMENTS('请一次选择 1 至 10 个文件，总大小不超过 16 MiB')
  }
}

export function assignShare(entry: MarketEntry | undefined, owner?: string, expected?: ShareTarget) {
  expireShares()
  const value = incomingShare.value
  const target = value && shareTarget(entry, value)
  if (!value || !target || assigned || (expected && !matchesTarget(expected, target))) {
    return false
  }
  assigned = { target, owner, value }
  incomingShare.value = undefined
  return true
}

export function restoreAssignedShare(id: string) {
  expireShares()
  if (assigned?.value.id === id && !incomingShare.value) {
    incomingShare.value = assigned.value
    assigned = undefined
  }
}

export function pruneAssignedShare(entries: readonly MarketEntry[]) {
  const current = assigned
  if (!current) {
    return
  }
  if (current.value.action && current.value.sourceAppId) {
    const source = entries.find((entry) => entry.release.appId === current.value.sourceAppId)
    if (source?.installation?.status !== 'active' || !source.installation.grants.includes(CALL_APPLICATION_ACTIONS_PERMISSION)) {
      clearAssignedShare()
      return
    }
  }
  const entry = entries.find((entry) => entry.release.appId === current.target.appId)
  if (!matchesTarget(current.target, shareTarget(entry, current.value))) {
    clearAssignedShare()
  }
}

function currentShare(entry: MarketEntry | undefined, owner?: string, windowKey = entry?.release.appId) {
  expireShares()
  if (assigned && assigned.owner === owner && (assigned.value.windowKey || assigned.target.windowKey || assigned.target.appId) === windowKey && matchesTarget(assigned.target, shareTarget(entry, assigned.value))) {
    return assigned.value
  }
}

export function takeIncomingShare(entry: MarketEntry | undefined, owner?: string, windowKey?: string) {
  const value = currentShare(entry, owner, windowKey)
  return value ? { text: value.text, files: [...value.files], id: value.id, ...(value.url && { url: value.url }), ...(value.action && { action: structuredClone(value.action) }) } : null
}

export async function ackIncomingShare(entry: MarketEntry | undefined, owner: string | undefined, id: unknown, windowKey?: string) {
  const value = currentShare(entry, owner, windowKey)
  if (!value || value.id !== id) {
    return false
  }
  await value.discard()
  if (assigned?.value === value) {
    assigned = undefined
  }
  return true
}

export async function dismissIncoming() {
  const current = incomingShare.value
  await current?.discard()
  if (incomingShare.value === current) {
    incomingShare.value = undefined
  }
}

function clearAssignedShare() {
  const current = assigned
  assigned = undefined
  void current?.value.discard().catch(() => {})
}

export function invalidateReceiver(registration: object) {
  if (assigned?.target.registration === registration) {
    clearAssignedShare()
  }
}

export function clearShareSession(includeExternal = false) {
  clearAssignedShare()
  const current = incomingShare.value
  if (current && (current.openWith || includeExternal)) {
    incomingShare.value = undefined
    void current.discard().catch(() => {})
  }
}

export function abandonOpenWith(appId: string, windowKey = appId) {
  if (incomingShare.value?.windowKey === windowKey) {
    void dismissIncoming()
  }
  if (assigned?.target.appId === appId && assigned.value.openWith && (assigned.value.windowKey || assigned.target.windowKey || appId) === windowKey) {
    clearAssignedShare()
  }
}

export function shareAwaitingReceipt() {
  expireShares()
  return !!assigned
}
