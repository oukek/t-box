import { computed, shallowRef } from 'vue'
import { application } from './runtime'

export const sharedAttachments = shallowRef<{ id: string, text: string, files: File[] }>()
export interface SharedReceipt {
  id: string
  file: File
}
export const sharedReceipt = computed<SharedReceipt | undefined>(() => {
  const share = sharedAttachments.value
  if (share?.files.length === 1 && share.files[0]?.type.startsWith('image/')) {
    return { id: share.id, file: share.files[0] }
  }
})
export const sharedAttachmentError = shallowRef('')
let savedShare = ''
let generation = 0
export function clearSharedAttachments() {
  generation++
  savedShare = ''
  sharedAttachments.value = undefined
  sharedAttachmentError.value = ''
}
export async function completeSharedAttachments(id: string) {
  savedShare = id
  if (sharedAttachments.value?.id === id) {
    sharedAttachments.value = undefined
  }
  await application.client.incomingShares.acknowledge(id)
}
export async function receiveSharedAttachments() {
  const current = generation
  try {
    const value = await application.client.incomingShares.take()
    if (current !== generation) {
      return
    }
    if (value?.id === savedShare) {
      await application.client.incomingShares.acknowledge(value.id)
      return
    }
    if (value) {
      sharedAttachments.value = value
    }
  } catch (error) {
    sharedAttachmentError.value = error instanceof Error ? error.message : '读取分享失败'
  }
}
