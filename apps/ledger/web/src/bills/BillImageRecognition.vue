<script setup lang="ts">
import type { RecognizedBillDraft } from '@t-box/ledger-contracts'
import type { SharedReceipt } from '../incomingShare'
import { AppIcon, Modal } from '@t-box/ui-kit'
import FileTrigger from '@t-box/ui-kit/FileTrigger.vue'
import { onBeforeUnmount, ref, watch } from 'vue'
import { ErrorCode } from '../error-codes.js'
import { application, createRequestId, runtime } from '../runtime'
import { request } from '../sdk'
import { createLedgerApi, recognitionAttemptEnded } from './ledgerApi'

const props = defineProps<{ ledgerId: string, available: boolean, disabled?: boolean, sharedReceipt?: SharedReceipt }>()
const emit = defineEmits<{ recognized: [drafts: RecognizedBillDraft[], resourceId: string, shareId?: string], refresh: [] }>()
const open = ref(false)
const busy = ref(false)
const error = ref('')
const preview = ref('')
const filename = ref('')
const encoded = ref('')
let key = ''
let uploadKey = ''
let resourceId = ''
let previewShareId: string | undefined
let pending: AbortController | undefined
let disposed = false
async function checkAccess(signal?: AbortSignal) {
  error.value = ''
  await request(`/ledgers/${encodeURIComponent(props.ledgerId)}/recognition-access`, { signal })
  return true
}
function clear() {
  if (preview.value) {
    URL.revokeObjectURL(preview.value)
  }
  preview.value = ''
  filename.value = ''
  encoded.value = ''
  resourceId = ''
  previewShareId = undefined
}
async function select([file]: File[], shareId?: string) {
  if (!file || busy.value || props.disabled) {
    return
  }
  error.value = ''
  if (!file.size || file.size > 10 * 1024 * 1024 || !file.type.startsWith('image/')) {
    error.value = '请选择 10 MB 以内的账单图片'
    return
  }
  clear()
  previewShareId = shareId
  preview.value = URL.createObjectURL(file)
  filename.value = file.name
  key = createRequestId()
  uploadKey = createRequestId()
  open.value = true
  busy.value = true
  const source = preview.value
  try {
    const image = new Image()
    image.src = source
    await image.decode()
    if (disposed || preview.value !== source) {
      return
    }
    if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth * image.naturalHeight > 40_000_000) {
      throw ErrorCode.INTERNAL_IMAGE_READ_FAILED('图片尺寸过大，请裁剪到交易凭证区域')
    }
    const scale = Math.min(1, 2400 / Math.max(image.naturalWidth, image.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(image.naturalWidth * scale)
    canvas.height = Math.round(image.naturalHeight * scale)
    const context = canvas.getContext('2d')
    if (!context) {
      throw ErrorCode.INTERNAL_IMAGE_READ_FAILED()
    }
    context.fillStyle = '#fff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    encoded.value = canvas.toDataURL('image/jpeg', 0.88).split(',')[1] || ''
  } catch (cause) {
    if (preview.value === source) {
      encoded.value = ''
      error.value = cause instanceof Error ? cause.message : '无法读取图片，请选择 JPEG、PNG 或 WebP 图片'
    }
  } finally {
    if (preview.value === source) {
      busy.value = false
    }
  }
}
async function prepareReceipt([file]: File[], receipt?: SharedReceipt) {
  if (!file || busy.value || open.value || props.disabled || !props.available) {
    return
  }
  const controller = new AbortController()
  pending = controller
  busy.value = true
  try {
    await checkAccess(controller.signal)
    controller.signal.throwIfAborted()
  } catch (cause) {
    if (!controller.signal.aborted) {
      error.value = !runtime.ios && cause instanceof Error ? cause.message : '暂时无法识别图片'
      emit('refresh')
    }
    return
  } finally {
    if (pending === controller) {
      pending = undefined
      busy.value = false
    }
  }
  if (!disposed && (!receipt || props.sharedReceipt === receipt)) {
    await select([file], receipt?.id)
  }
}
function openSharedReceipt() {
  const receipt = props.sharedReceipt
  if (receipt) {
    return prepareReceipt([receipt.file], receipt)
  }
}
watch(() => props.sharedReceipt, (receipt, previous) => {
  if (previous && pending && (previewShareId === previous.id || !open.value)) {
    pending.abort()
    pending = undefined
    busy.value = false
  }
  if (previewShareId && previewShareId !== receipt?.id) {
    open.value = false
    busy.value = false
    clear()
  }
})
// A shared receipt may arrive before the passive quota probe resolves. Do not
// reopen a cancelled preview when the foreground or quota state changes.
let prompted: SharedReceipt | undefined
watch([() => props.sharedReceipt, () => props.available], ([receipt, available]) => {
  if (receipt && available && !props.disabled && prompted !== receipt) {
    prompted = receipt
    void openSharedReceipt()
  }
}, { immediate: true })
function close() {
  if (busy.value) {
    return
  }
  open.value = false
  error.value = ''
  clear()
}
async function recognize() {
  if (busy.value || !encoded.value || props.disabled || !props.available) {
    return
  }
  busy.value = true
  error.value = ''
  const controller = new AbortController()
  pending = controller
  const root = `/ledgers/${encodeURIComponent(props.ledgerId)}`
  try {
    if (!resourceId) {
      const name = `${filename.value.replace(/\.[^.]+$/, '').slice(0, 196)}.jpg`
      const { data } = await request<{ data: { id: string } }>(`${root}/attachment-resources`, {
        method: 'POST',
        body: JSON.stringify({ name, base64: encoded.value, purpose: 'recognition' }),
        headers: { 'Idempotency-Key': uploadKey },
        signal: controller.signal,
      })
      controller.signal.throwIfAborted()
      resourceId = data.id
    }
    const result = await createLedgerApi(props.ledgerId).recognize({ resourceId }, key, controller.signal)
    if (controller.signal.aborted || disposed) {
      return
    }
    emit('recognized', result.data.drafts, resourceId, previewShareId)
    open.value = false
    clear()
  } catch (cause) {
    const { code } = (cause ?? {}) as { code?: string }
    if (!disposed && !controller.signal.aborted) {
      const message = cause instanceof Error ? cause.message : '识别失败'
      const quotaDenied = code === 'QUOTA_INSUFFICIENT' || code === 'BALANCE_INSUFFICIENT' || code === 'QUOTA_TASK_LIMIT'
      error.value = runtime.ios
        ? '识别暂时不可用，可手动记账。'
        : quotaDenied
          ? message
          : message + '。可重试或手动记账；重新识别可能产生新的 AI 用量。'
    }
    if (!controller.signal.aborted && recognitionAttemptEnded(cause)) {
      key = createRequestId()
    }
  } finally {
    if (pending === controller) {
      busy.value = false
      pending = undefined
      emit('refresh')
    }
  }
}
onBeforeUnmount(() => {
  disposed = true
  pending?.abort()
  clear()
})
</script>

<template>
  <FileTrigger
    v-if="available"
    :select="application.client.files.selectLocal"
    :sources="['camera', 'photos']"
    accept="image/*"
    :disabled="disabled || busy"
    class="button button-secondary"
    @files="prepareReceipt"
    @error="error = $event"
  >
    <AppIcon name="image" :size="17" />图片识别
  </FileTrigger>
  <button
    v-if="available && sharedReceipt"
    type="button"
    class="button button-secondary"
    :disabled="disabled || busy"
    @click="openSharedReceipt"
  >识别分享图片</button>
  <p
    v-if="available && error && !open"
    class="form-error"
    role="alert"
  >{{ error }}</p>
  <Modal
    v-if="open"
    :open="open"
    title="识别账单图片"
    :busy="busy"
    @close="close"
  >
    <img
      v-if="preview"
      :src="preview"
      alt="待识别的账单图片"
      class="bill-recognition-preview"
    >
    <p class="bill-recognition-name">{{ filename }}</p>
    <p class="feature-hint">一张图可识别多笔独立结算。同一次结算的多件商品只记实付总额。{{ runtime.ios ? '识别会上传图片进行云端处理' : '识别会上传图片并使用 AI 额度' }}，成功后图片随草稿作为附件，确认保存后才记账。</p>
    <p v-if="!available && !busy" class="form-error">识别暂时不可用，可关闭后手动记账。</p>
    <p v-if="busy" role="status">{{ encoded ? '正在识别账单…' : '正在处理图片…' }}</p>
    <p
      v-if="error"
      class="form-error"
      role="alert"
    >{{ error }}</p>
    <template #footer>
      <button
        type="button"
        class="button button-secondary"
        :disabled="busy"
        @click="close"
      >取消</button>
      <button
        type="button"
        class="button button-primary"
        :disabled="busy || !encoded || !available"
        @click="recognize"
      >{{ busy ? encoded ? '正在识别…' : '正在处理图片…' : '识别并填入账单' }}</button>
    </template>
  </Modal>
</template>

<style scoped>
.bill-recognition-preview {
  display: block;
  width: 100%;
  max-height: 38dvh;
  object-fit: contain;
  border-radius: 10px;
  background: #f3f6f6;
}
.bill-recognition-name {
  font-size: 12px;
  color: var(--muted);
  overflow-wrap: anywhere;
}
</style>
