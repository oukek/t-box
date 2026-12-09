<script setup lang="ts">
import { closeDialog, focusFirstDialogTextField, showDialog } from '@t-box/ui-kit/dialogFocus'
import { nextTick, onBeforeUnmount, ref, useId, watch } from 'vue'
import { lockScroll } from '../core/overlay'
import AdminButton from './AdminButton.vue'
import AdminIcon from './AdminIcon.vue'

const props = withDefaults(
  defineProps<{
    open: boolean
    title: string
    description?: string
    busy?: boolean
    compact?: boolean
  }>(),
  { busy: false },
)
const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement>()
const titleId = useId()
const descriptionId = useId()
let release: (() => void) | undefined
function requestClose() {
  if (!props.busy) {
    emit('close')
  }
}
function backdrop(event: MouseEvent) {
  if (event.target !== dialog.value) {
    return
  }
  const bounds = dialog.value!.getBoundingClientRect()
  if (
    event.clientX < bounds.left ||
    event.clientX > bounds.right ||
    event.clientY < bounds.top ||
    event.clientY > bounds.bottom
  ) {
    requestClose()
  }
}
watch(
  () => props.open,
  async (open) => {
    if (open) {
      await nextTick()
      if (!props.open || !dialog.value) {
        return
      }
      if (!dialog.value.open) {
        showDialog(dialog.value)
        focusFirstDialogTextField(dialog.value)
        release = lockScroll()
      }
    } else {
      closeDialog(dialog.value)
      release?.()
      release = undefined
    }
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  closeDialog(dialog.value)
  release?.()
})
</script>

<template>
  <dialog
    ref="dialog"
    class="admin-dialog"
    :class="{ compact }"
    :aria-labelledby="titleId"
    :aria-describedby="description ? descriptionId : undefined"
    @cancel.self.prevent="requestClose"
    @click="backdrop"
  >
    <header class="dialog-heading">
      <div>
        <h2 :id="titleId">
          {{ title }}
        </h2>
        <p v-if="description" :id="descriptionId">
          {{ description }}
        </p>
      </div>
      <AdminButton
        type="button"
        class="icon-button"
        aria-label="关闭弹窗"
        :disabled="busy"
        @click="requestClose"
      >
        <AdminIcon name="close" />
      </AdminButton>
    </header>
    <div v-if="open" class="dialog-body dialog-form">
      <slot />
    </div>
    <footer v-if="open && $slots.footer" class="dialog-footer">
      <slot name="footer" />
    </footer>
  </dialog>
</template>
