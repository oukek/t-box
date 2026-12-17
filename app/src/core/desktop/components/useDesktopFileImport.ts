import type { FilePickOptions } from '@t-box/app-contracts'
import { ref, watch } from 'vue'
import { selectHostFiles } from '../../app-runtime/fileSelection'
import { chooseFilesReceiver } from '../../app-runtime/incomingShares'
import { identity } from '../../session'

export function useDesktopFileImport(onDesktop: () => boolean) {
  const draggingFiles = ref(false)
  const error = ref('')
  let generation = 0

  watch([onDesktop, () => identity.user?.id], () => {
    generation++
    draggingFiles.value = false
    error.value = ''
  }, { flush: 'sync' })

  function openFiles(files: readonly File[]) {
    error.value = ''
    if (!identity.user) {
      error.value = '请先登录方舟，再选择接收文件的应用。'
      return
    }
    try {
      chooseFilesReceiver(files)
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '无法打开这些文件。'
    }
  }

  function targetsDesktop(event: DragEvent) {
    return onDesktop() && event.target instanceof Element && !event.target.closest('.app-window, dialog')
  }

  function dragOver(event: DragEvent) {
    if (!event.dataTransfer?.types.includes('Files')) {
      return
    }
    event.preventDefault()
    draggingFiles.value = targetsDesktop(event)
    event.dataTransfer.dropEffect = draggingFiles.value ? 'copy' : 'none'
  }

  function dragLeave(event: DragEvent) {
    if (!(event.relatedTarget instanceof Node && (event.currentTarget as HTMLElement).contains(event.relatedTarget))) {
      draggingFiles.value = false
    }
  }

  function drop(event: DragEvent) {
    draggingFiles.value = false
    const transfer = event.dataTransfer
    if (!transfer?.types.includes('Files')) {
      return
    }
    event.preventDefault()
    if (!targetsDesktop(event)) {
      return
    }
    if ([...transfer.items].some((item) => item.kind === 'file' && item.webkitGetAsEntry?.()?.isDirectory) || !transfer.files.length) {
      error.value = '请拖入文件。文件夹可打开后再选择其中的文件。'
      return
    }
    openFiles([...transfer.files])
  }

  async function selectFiles(options: FilePickOptions, request: { signal: AbortSignal }) {
    const started = generation
    error.value = ''
    const files = await selectHostFiles(options, request)
    return started === generation ? files : []
  }

  return { draggingFiles, error, dragOver, dragLeave, drop, openFiles, selectFiles }
}
