import type { Incoming } from './incomingShares'
import { shallowRef } from 'vue'
import { appCatalog } from './catalog'
import { chooseFilesReceiver, shareTarget, validateTransferFiles } from './incomingShares'

const dragType = 'application/x-tbox-file-transfer'
interface FileDrag {
  sourceKey: string
  share: Incoming
  dragging: boolean
  error?: string
  check(): void
  finish(): void
}
export const fileDrag = shallowRef<FileDrag>()

export function prepareFileDrag(sourceKey: string, file: File, check: () => void, finish: () => void) {
  check()
  validateTransferFiles([file])
  fileDrag.value = { sourceKey, share: { id: crypto.randomUUID(), text: '', files: [file], discard: async () => {} }, dragging: false, check, finish }
}

export function beginFileDrag(event: DragEvent) {
  const current = fileDrag.value
  const transfer = event.dataTransfer
  if (!current || !transfer) {
    event.preventDefault()
    return
  }
  try {
    current.check()
  } catch {
    event.preventDefault()
    fileDrag.value = undefined
    return
  }
  transfer.setData(dragType, current.share.id)
  transfer.effectAllowed = 'copy'
  fileDrag.value = { ...current, dragging: true, error: '' }
}

export function endFileDrag() {
  if (fileDrag.value?.dragging) {
    fileDrag.value = { ...fileDrag.value, dragging: false }
  }
}

export function fileDragTarget(appId: string, windowKey: string) {
  const current = fileDrag.value
  if (current && windowKey !== current.sourceKey && !appCatalog.stale) {
    return shareTarget(appCatalog.entries.find((entry) => entry.release.appId === appId), { ...current.share, windowKey })
  }
}

export function fileDragOver(event: DragEvent, appId: string, windowKey: string) {
  if (event.dataTransfer?.types.includes(dragType)) {
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = fileDragTarget(appId, windowKey) ? 'copy' : 'none'
  }
}

export function finishFileDrag(destination?: { appId: string, key: string }, event?: DragEvent) {
  const current = fileDrag.value
  if (!current) {
    return
  }
  let target: ReturnType<typeof fileDragTarget>
  if (destination) {
    event?.preventDefault()
    event?.stopPropagation()
    if (!current.dragging || event?.dataTransfer?.getData(dragType) !== current.share.id) {
      return
    }
    target = fileDragTarget(destination.appId, destination.key)
    if (!target) {
      fileDrag.value = { ...current, error: '此应用无法接收该文件，请使用「打开方式」选择接收应用。' }
      return
    }
  }
  try {
    current.check()
    chooseFilesReceiver(current.share.files, target, destination?.key)
  } catch (cause) {
    fileDrag.value = { ...current, error: cause instanceof Error ? cause.message : '无法交付文件' }
    return
  }
  fileDrag.value = undefined
  current.finish()
}
