<script setup lang="ts">
import { DialogHost, dialogScopeKey } from '@t-box/ui-kit/dialog'
import { computed, onBeforeUnmount, onMounted, provide, shallowRef } from 'vue'

const props = defineProps<{ desktop: boolean, visible: boolean, active: boolean }>()
const frame = shallowRef<HTMLElement>()
const target = shallowRef<HTMLElement | null>(null)
const stack = shallowRef<HTMLDialogElement[]>([])
const top = computed(() => stack.value.at(-1))
function updateStack() {
  stack.value.forEach((dialog, index) => {
    dialog.style.zIndex = String(index + 1)
    dialog.inert = dialog !== top.value
  })
}

provide(dialogScopeKey, {
  target,
  enabled: computed(() => props.desktop),
  visible: computed(() => props.visible),
  active: computed(() => props.active),
  attach(dialog) {
    stack.value = [...stack.value, dialog]
    updateStack()
    return () => {
      stack.value = stack.value.filter((item) => item !== dialog)
      dialog.inert = false
      dialog.style.removeProperty('z-index')
      updateStack()
    }
  },
})

function cancelTop() {
  const dialog = top.value
  if (dialog?.dispatchEvent(new Event('cancel', { cancelable: true }))) {
    dialog.close()
  }
}
function keydown(event: KeyboardEvent) {
  if (!props.active || !top.value || event.defaultPrevented || event.isComposing || document.querySelector('dialog:modal')) {
    return
  }
  const focused = document.activeElement
  if (event.key === 'Escape' && (focused === document.body || !!frame.value?.closest('.app-window')?.contains(focused))) {
    event.preventDefault()
    cancelTop()
  }
}

onMounted(() => window.addEventListener('keydown', keydown))
onBeforeUnmount(() => window.removeEventListener('keydown', keydown))
</script>

<template>
  <div ref="frame" class="window-content-frame">
    <div class="app-window-content" :inert="!!top">
      <DialogHost scope="window"><slot /></DialogHost>
    </div>
    <div
      ref="target"
      class="window-dialog-layer"
      :class="{ 'has-dialog': !!top, 'has-managed-mask': top?.hasAttribute('data-managed-dialog') }"
      @click.self="cancelTop"
    />
  </div>
</template>

<style scoped>
.window-content-frame {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  position: relative;
  container-type: size;
}
.window-dialog-layer {
  position: absolute;
  z-index: 1;
  inset: 0;
  pointer-events: none;
}
.window-dialog-layer.has-dialog {
  pointer-events: auto;
  --dialog-top: 0px;
  --dialog-bottom: 0px;
  --dialog-height: 100cqh;
  --tbox-content-safe-top: 0px;
}
.window-dialog-layer.has-dialog:not(.has-managed-mask) {
  background: #122a3e66;
}
.window-dialog-layer :deep(.sheet-bottom[data-window-dialog]) {
  inset: 0;
  margin: auto;
  width: min(560px, calc(100% - 32px));
  border-radius: 12px;
  animation: none;
}
.window-dialog-layer :deep(.sheet-bottom[data-window-dialog]::before) {
  display: none;
}
.window-dialog-layer :deep(dialog[data-window-dialog]:not([data-managed-dialog])) {
  position: absolute;
  max-height: calc(100% - 24px);
  max-width: 100%;
}
.window-dialog-layer :deep(.side-panel[data-window-dialog]) {
  height: 100%;
  max-height: 100%;
}
</style>
