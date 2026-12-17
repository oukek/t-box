<script setup lang="ts">
import type { Ledger } from '@t-box/ledger-contracts'
import { AppIcon, BottomSheet } from '@t-box/ui-kit'
import { computed, ref, watch } from 'vue'
import { requestApplicationAuthorization } from '../applicationAuthorization'
import { sharedReceipt } from '../incomingShare'
import { canCloseLedger } from '../runtime'
import { bookState, loadBooks } from './bookStore'

const emit = defineEmits<{ choose: [ledgerId: string, shareId: string] }>()
const open = ref(false)
const authorizing = ref(false)
const error = ref('')
const books = computed(() => bookState.books.filter((book) => !book.archived && book.role !== 'viewer' && book.template !== 'debt'))

watch(() => sharedReceipt.value?.id, (id) => {
  open.value = Boolean(id)
  error.value = ''
}, { immediate: true })

async function choose(book: Ledger) {
  const id = sharedReceipt.value?.id
  if (!id || authorizing.value) {
    return
  }
  if (!canCloseLedger()) {
    error.value = '请先保存或取消正在编辑的账单，再继续处理分享图片。'
    return
  }
  error.value = ''
  if (book.hasPassword && (book.locked || book.authorizationScope !== 'write')) {
    authorizing.value = true
    open.value = false
    try {
      const { authorized } = await requestApplicationAuthorization({
        ledgerId: book.id,
        ledgerName: book.name,
        scope: 'write',
        purpose: '使用分享图片记账',
      })
      if (sharedReceipt.value?.id !== id) {
        return
      }
      if (!authorized) {
        open.value = true
        return
      }
    } catch (cause) {
      if (sharedReceipt.value?.id === id) {
        error.value = cause instanceof Error ? cause.message : '账本授权失败'
        open.value = true
      }
      return
    } finally {
      authorizing.value = false
    }
  }
  const current = books.value.find((item) => item.id === book.id)
  if (!current || current.locked || (current.hasPassword && current.authorizationScope !== 'write')) {
    error.value = '该账本暂时无法记账，请重新选择。'
    open.value = true
    return
  }
  open.value = false
  emit('choose', book.id, id)
}

function show() {
  if (!authorizing.value) {
    error.value = ''
    open.value = true
  }
}
defineExpose({ show })
</script>

<template>
  <BottomSheet
    :open="open"
    title="选择账本"
    compact
    @close="open = false"
  >
    <p v-if="sharedReceipt" class="feature-hint">{{ sharedReceipt.file.name }}</p>
    <p
      v-if="error || bookState.error"
      class="form-error"
      role="alert"
    >{{ error || bookState.error }}</p>
    <p
      v-if="bookState.loading"
      class="feature-hint"
      role="status"
    >正在读取账本…</p>
    <button
      v-else-if="bookState.error"
      type="button"
      class="button button-secondary"
      @click="loadBooks"
    >重新读取账本</button>
    <p v-else-if="!books.length" class="feature-hint">没有可写入的日常或综合账本。</p>
    <div class="receipt-books">
      <button
        v-for="book in books"
        :key="book.id"
        type="button"
        class="button button-secondary"
        :disabled="bookState.loading || !!bookState.error"
        @click="choose(book)"
      >
        <span>{{ book.name }}</span>
        <AppIcon
          v-if="book.hasPassword && (book.locked || book.authorizationScope !== 'write')"
          name="lock"
          :size="16"
        />
      </button>
    </div>
    <template #footer>
      <button
        type="button"
        class="button button-secondary"
        @click="open = false"
      >暂不处理</button>
    </template>
  </BottomSheet>
</template>

<style scoped>
.receipt-books {
  display: grid;
  gap: 8px;
}
.receipt-books .button {
  display: flex;
  justify-content: space-between;
  text-align: start;
}
</style>
