import { SdkErrorCode } from '@t-box/app-sdk'
import { shallowRef } from 'vue'

interface Panel {
  app: string
  action: 'read' | 'write' | 'save' | 'share' | 'preview'
  file?: File
  value?: string | Blob
  check(): void
  finish(value: unknown): void
}
export const filePanel = shallowRef<Panel>()
export function presentFileAction(method: string, args: Record<string, unknown>, app: string, signal: AbortSignal, check: () => void) {
  if (filePanel.value) {
    throw SdkErrorCode.DEVICE_BUSY()
  }
  const action = args.action as Panel['action']
  if (method === 'files.present') {
    if (!['save', 'share', 'preview'].includes(action) || !(args.file instanceof File) || args.file.size > 32 * 1024 * 1024 || !args.file.name || /[\\/\0]/.test(args.file.name)) {
      throw SdkErrorCode.INVALID_ARGUMENTS()
    }
  } else if (!['read', 'write'].includes(action) || (action === 'write' && !(typeof args.value === 'string' && args.value.length <= 60000) && !(args.value instanceof Blob && args.value.type === 'image/png' && args.value.size <= 16 * 1024 * 1024))) {
    throw SdkErrorCode.INVALID_ARGUMENTS()
  }
  return new Promise((resolve) => {
    const abort = () => finish(action === 'read' ? null : false)
    function finish(value: unknown) {
      if (filePanel.value?.finish !== finish) {
        return
      }
      filePanel.value = undefined
      signal.removeEventListener('abort', abort)
      resolve(value)
    }
    signal.addEventListener('abort', abort, { once: true })
    filePanel.value = { app, action, file: args.file as File | undefined, value: args.value as Panel['value'], check, finish }
  })
}
export interface Incoming { id: string, text: string, files: File[], discard(): Promise<unknown> }
export const incomingShare = shallowRef<Incoming>()
let assigned: { id: string, app: string, owner?: string, value: Incoming } | undefined
export function assignShare(app: string, owner?: string) {
  if (!incomingShare.value) {
    return
  }
  assigned = { id: incomingShare.value.id, app, owner, value: incomingShare.value }
  incomingShare.value = undefined
}
export function takeIncomingShare(app: string, owner?: string) {
  if (!assigned || assigned.app !== app || assigned.owner !== owner) {
    return null
  }
  return { text: assigned.value.text, files: assigned.value.files, id: assigned.id }
}
export async function ackIncomingShare(app: string, owner: string | undefined, id: unknown) {
  if (!assigned || assigned.id !== id || assigned.app !== app || assigned.owner !== owner) {
    return false
  }
  const current = assigned
  await current.value.discard()
  if (assigned === current) {
    assigned = undefined
  }
  return true
}
export async function dismissIncoming() {
  const current = incomingShare.value
  if (current) {
    await current.discard()
  }
  if (incomingShare.value === current) {
    incomingShare.value = undefined
  }
}
export function clearAssignedShare() {
  assigned = undefined
}

export function shareAwaitingReceipt() {
  return !!assigned
}
