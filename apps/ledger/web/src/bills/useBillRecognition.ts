import type { RecognizedBillDraft } from '@t-box/ledger-contracts'
import type { SharedReceipt } from '../incomingShare'
import type { useLedger } from './useLedger'
import { computed, onScopeDispose, ref, watch } from 'vue'
import { completeSharedAttachments, sharedAttachments } from '../incomingShare'
import { createRequestId, identity, runtime } from '../runtime'
import { isAmountExpression } from './amountExpression'
import { createLedgerApi, recognitionAttemptEnded } from './ledgerApi'
import { useRecognitionAccess } from './useRecognitionAccess'

/** Keep recognition and incoming share acknowledgement scoped to the current bill editor. */
export function useBillRecognition(
  props: { ledgerId: string, canWrite: boolean, sharedReceipt?: SharedReceipt },
  editor: ReturnType<typeof useLedger>,
) {
  const { drafts, draft, editingId, editorOpen, saving, formError, applyRecognition, openEditor, saveBill, toast } = editor
  const { recognitionAvailable, refreshRecognitionAccess } = useRecognitionAccess(() => props.ledgerId, () => props.canWrite)
  const uploadingAttachments = ref(false)
  const incomingId = ref('')
  const importedFiles = ref<File[]>([])
  const recognizing = ref(false)
  const reviewing = computed(() => drafts.value.length > 1)
  const allowText = computed(() => !editingId.value && !reviewing.value && recognitionAvailable.value)
  const hasDescription = computed(() => !isAmountExpression(draft.value.amount))
  let pendingText: AbortController | undefined
  let attempt: { text: string, key: string } | undefined
  async function recognizeText() {
    const text = draft.value.amount.trim()
    if (!allowText.value || recognizing.value || !hasDescription.value || !text || !editorOpen.value || saving.value || uploadingAttachments.value) {
      return
    }
    if (attempt?.text !== text) {
      attempt = { text, key: createRequestId() }
    }
    const controller = new AbortController()
    pendingText = controller
    recognizing.value = true
    formError.value = ''
    try {
      const { data } = await createLedgerApi(props.ledgerId).recognize({ text }, attempt.key, controller.signal)
      if (!controller.signal.aborted && draft.value.amount.trim() === text) {
        applyRecognition(data.drafts)
        attempt = undefined
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        if (recognitionAttemptEnded(cause)) {
          attempt = undefined
        }
        formError.value = !runtime.ios && cause instanceof Error ? cause.message : '识别未完成，请重试或手动记账'
      }
    } finally {
      if (pendingText === controller) {
        pendingText = undefined
        recognizing.value = false
        void refreshRecognitionAccess()
      }
    }
  }
  function clearRecognition() {
    pendingText?.abort()
    pendingText = undefined
    recognizing.value = false
    attempt = undefined
  }
  watch(() => identity.user?.id, clearRecognition, { flush: 'sync' })
  onScopeDispose(clearRecognition)
  async function fillRecognizedBill(results: RecognizedBillDraft[], resourceId: string, shareId?: string) {
    const receipt = shareId ? props.sharedReceipt : undefined
    if (editorOpen.value || (shareId && receipt?.id !== shareId)) {
      return
    }
    await openEditor()
    applyRecognition(results, resourceId)
    if (receipt) {
      incomingId.value = receipt.id
      importedFiles.value = [receipt.file]
    }
  }
  const pendingFiles = computed(() => incomingId.value === sharedAttachments.value?.id
    ? sharedAttachments.value.files.filter((file) => !importedFiles.value.includes(file))
    : [])
  async function openSharedBill() {
    incomingId.value = sharedAttachments.value?.id || ''
    importedFiles.value = []
    await openEditor()
    draft.value.note = sharedAttachments.value?.text.slice(0, 200) || ''
  }
  async function saveWithShare() {
    if (uploadingAttachments.value || recognizing.value || hasDescription.value) {
      return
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
    if (open) {
      void refreshRecognitionAccess()
    } else {
      clearRecognition()
      incomingId.value = ''
      importedFiles.value = []
    }
  }, { flush: 'sync' })
  return {
    recognitionAvailable,
    refreshRecognitionAccess,
    recognizing,
    reviewing,
    allowText,
    hasDescription,
    recognizeText,
    fillRecognizedBill,
    importedFiles,
    uploadingAttachments,
    pendingFiles,
    openSharedBill,
    saveWithShare,
  }
}
