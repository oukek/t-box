import type { SharedReceipt } from '../incomingShare'
import type { useLedger } from './useLedger'
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { completeSharedAttachments, sharedAttachments } from '../incomingShare'
import { createRequestId, identity, runtime } from '../runtime'
import { createLedgerApi, recognitionAttemptEnded } from './ledgerApi'
import { quickBill } from './quickBill'
import { receiptImage } from './receiptImage'
import { recognitionMessage } from './recognitionMessage'
import { useRecognitionAccess } from './useRecognitionAccess'

/** Keep recognition and incoming share acknowledgement scoped to the current bill editor. */
export function useBillRecognition(
  props: { ledgerId: string, canWrite: boolean, sharedReceipt?: SharedReceipt },
  editor: ReturnType<typeof useLedger>,
) {
  const { drafts, draft, editingId, editorOpen, saving, formError, applyRecognition, openEditor, saveBill, toast, setBillType } = editor
  const { recognitionAvailable, refreshRecognitionAccess } = useRecognitionAccess(() => props.ledgerId, () => props.canWrite)
  const uploadingAttachments = ref(false)
  const incomingId = ref('')
  const importedFiles = ref<File[]>([])
  const recognizing = ref(false)
  const reviewing = computed(() => drafts.value.length > 1)
  const description = ref('')
  const image = shallowRef<ReturnType<typeof receiptImage>>()
  const recognized = ref(false)
  const canRecognize = computed(() => recognitionAvailable.value && (!editorOpen.value || (!editingId.value && !recognized.value && !incomingId.value)))
  // Only a fresh, untouched editor may follow an eligibility reply arriving after opening.
  const mode = ref<'auto' | 'manual' | 'smart'>('manual')
  const smart = computed(() => editorOpen.value && canRecognize.value && mode.value !== 'manual')
  const entryType = computed(() => smart.value ? 'smart' : draft.value.type)
  const ready = computed(() => !!image.value || !!description.value.trim())
  let pending: AbortController | undefined
  let attempt: { source: string, key: string } | undefined

  let suggestedNote = ''
  function prefillQuickEntry(input: string) {
    description.value = input
    const prefill = quickBill(input)
    if (prefill.type) {
      setBillType(prefill.type)
    }
    draft.value.amount = prefill.amount
    suggestedNote = prefill.note
    draft.value.note = suggestedNote
  }

  function selectMode(value: 'expense' | 'income' | 'smart') {
    if (recognizing.value || uploadingAttachments.value) {
      return
    }
    if (value === 'smart') {
      if (canRecognize.value) {
        mode.value = 'smart'
      }
    } else {
      mode.value = 'manual'
      setBillType(value)
    }
  }
  function keepManual() {
    if (!smart.value) {
      mode.value = 'manual'
    }
  }
  function removeImage() {
    image.value?.dispose()
    image.value = undefined
  }
  function clearRecognition() {
    pending?.abort()
    pending = undefined
    recognizing.value = false
    recognized.value = false
    description.value = ''
    suggestedNote = ''
    mode.value = 'manual'
    attempt = undefined
    removeImage()
    incomingId.value = ''
    importedFiles.value = []
  }
  function selectImage(file: File, receipt?: SharedReceipt) {
    if (!canRecognize.value || recognizing.value || saving.value || uploadingAttachments.value) {
      return
    }
    if (!editorOpen.value) {
      void openEditor()
    }
    mode.value = 'smart'
    if (!file.size || file.size > 10 * 1024 * 1024 || !file.type.startsWith('image/')) {
      formError.value = '请选择 10 MB 以内的账单图片'
      return
    }
    removeImage()
    image.value = receiptImage(file, receipt?.id)
  }
  function imageError() {
    formError.value = '未能选择图片，请检查权限后重试。'
  }
  async function recognize() {
    if (!smart.value || !ready.value || recognizing.value || !editorOpen.value || saving.value || uploadingAttachments.value) {
      return
    }
    const text = description.value.trim()
    const selected = image.value
    const controller = new AbortController()
    pending = controller
    recognizing.value = true
    formError.value = ''
    try {
      const resourceId = await selected?.upload(props.ledgerId, controller.signal)
      controller.signal.throwIfAborted()
      const source = resourceId ? 'image:' + resourceId : 'text:' + text
      if (attempt?.source !== source) {
        attempt = { source, key: createRequestId() }
      }
      const { data } = await createLedgerApi(props.ledgerId).recognize(resourceId ? { resourceId } : { text }, attempt.key, controller.signal)
      controller.signal.throwIfAborted()
      if (!data.drafts.length) {
        formError.value = '没有识别出明确的收支，请补充信息后重试。'
        attempt = undefined
        return
      }
      recognized.value = true
      mode.value = 'manual'
      // Keep a manually edited note. A generated fallback must not replace
      // the first result's own note when the input contains several payments.
      if (suggestedNote && draft.value.note === suggestedNote) {
        draft.value.note = ''
      }
      applyRecognition(data.drafts, resourceId)
      if (selected?.shareId) {
        incomingId.value = selected.shareId
        importedFiles.value = [selected.file]
      }
      removeImage()
      description.value = ''
      attempt = undefined
    } catch (cause) {
      if (!controller.signal.aborted) {
        if (recognitionAttemptEnded(cause)) {
          attempt = undefined
        }
        formError.value = recognitionMessage(cause, runtime.ios)
      }
    } finally {
      if (pending === controller) {
        pending = undefined
        recognizing.value = false
        void refreshRecognitionAccess()
      }
    }
  }
  const pendingFiles = computed(() => incomingId.value && sharedAttachments.value && incomingId.value === sharedAttachments.value.id
    ? sharedAttachments.value.files.filter((file) => !importedFiles.value.includes(file))
    : [])
  async function openSharedBill() {
    incomingId.value = sharedAttachments.value?.id || ''
    importedFiles.value = []
    await openEditor()
    draft.value.note = sharedAttachments.value?.text.slice(0, 200) || ''
  }
  async function submitEditor() {
    if (uploadingAttachments.value || recognizing.value) {
      return
    }
    if (smart.value) {
      return recognize()
    }
    if (pendingFiles.value.length) {
      formError.value = '请先导入分享附件，再保存账单'
      return
    }
    const id = incomingId.value
    await saveBill()
    if (!editorOpen.value && id) {
      try {
        await completeSharedAttachments(id)
      } catch {
        toast.value = '账单已保存，分享接收回执暂未确认'
      }
    }
  }

  watch(editorOpen, (open) => {
    if (!open) {
      formError.value = ''
      clearRecognition()
      return
    }
    mode.value = editingId.value || incomingId.value ? 'manual' : 'auto'
    void refreshRecognitionAccess()
  }, { flush: 'sync' })
  watch([() => identity.user?.id, () => props.ledgerId], clearRecognition, { flush: 'sync' })
  watch(() => props.sharedReceipt?.id, (id) => {
    if (image.value?.shareId && image.value.shareId !== id) {
      clearRecognition()
      editor.closeEditor()
    }
  }, { flush: 'sync' })
  let prompted: SharedReceipt | undefined
  watch([() => props.sharedReceipt, recognitionAvailable], ([receipt, available]) => {
    if (receipt && available && !editorOpen.value && prompted !== receipt) {
      prompted = receipt
      selectImage(receipt.file, receipt)
    }
  }, { immediate: true })
  onScopeDispose(clearRecognition)
  return {
    recognitionAvailable,
    recognizing,
    reviewing,
    canRecognize,
    smart,
    entryType,
    ready,
    selectMode,
    prefillQuickEntry,
    keepManual,
    description,
    image,
    selectImage,
    removeImage,
    imageError,
    importedFiles,
    uploadingAttachments,
    pendingFiles,
    openSharedBill,
    submitEditor,
  }
}
