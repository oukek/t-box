<script setup lang="ts">
import { Modal } from '@t-box/ui-kit'
import { ref, watch } from 'vue'

const props = defineProps<{ error?: string, notice?: string, retry?: () => unknown }>()
const emit = defineEmits<{ dismiss: [] }>()
const open = ref(false)
const toast = ref<HTMLElement>()
const visible = ref(false)
watch(() => props.error, (value) => {
  open.value = !!value
}, { immediate: true })
watch(() => props.notice, (value, _, cleanup) => {
  visible.value = !!value
  if (value) {
    const timer = setTimeout(() => {
      visible.value = false
    }, 2900)
    cleanup(() => clearTimeout(timer))
  }
}, { immediate: true })
watch(toast, (node) => node?.showPopover?.(), { flush: 'post' })
function dismiss() {
  open.value = false
  emit('dismiss')
}
</script>

<template>
  <Modal
    v-if="open"
    :open="open"
    title="提示"
    @close="dismiss"
  >
    <div role="alert">{{ error }}</div>
    <template #footer>
      <button
        type="button"
        class="button button-secondary"
        @click="dismiss"
      >知道了</button>
      <button
        v-if="retry"
        type="button"
        class="button button-primary"
        @click="dismiss(); retry()"
      >重新加载</button>
    </template>
  </Modal>
  <button
    v-else-if="error && retry"
    type="button"
    class="button button-secondary"
    @click="retry()"
  >重新加载</button>
  <div
    v-if="visible && !error"
    ref="toast"
    class="ledger-toast"
    role="status"
    popover="manual"
  >{{ notice }}</div>
</template>

<style scoped>
.ledger-toast {
  position: fixed;
  inset: auto 0 max(28px, env(safe-area-inset-bottom));
  margin: 0 auto;
  pointer-events: none;
  width: fit-content;
  max-width: calc(100% - 48px);
  padding: 12px 18px;
  border: 0;
  border-radius: 10px;
  background: var(--ink, #203447);
  color: white;
  box-shadow: 0 6px 30px #20344725;
  font-size: 14px;
  overflow-wrap: anywhere;
  z-index: 30;
}
</style>
