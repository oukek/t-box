<script setup lang="ts">
import { handleDialogCancel } from '../native/dialogCancel'
import { useDialog } from '../native/useDialog'

defineOptions({ inheritAttrs: false })

const props = defineProps<{ open: boolean, title: string, busy?: boolean, hideClose?: boolean, windowContent?: boolean }>()
const emit = defineEmits<{ close: [], opened: [] }>()
const { dialog, closed, target } = useDialog(() => props.open, { opened: () => emit('opened') })
</script>

<template>
  <Teleport :to="target || 'body'" :disabled="!target">
    <dialog
      ref="dialog"
      v-bind="$attrs"
      class="dialog book-dialog"
      :class="{ 'dialog-window-content': windowContent }"
      :aria-label="title"
      @cancel="
        (event) => handleDialogCancel(event, dialog, busy, () => emit('close'))
      "
      @close="closed"
      @click="(event) => event.target === dialog && !busy && emit('close')"
    >
      <div class="dialog-content">
        <header v-if="!windowContent" class="dialog-heading">
          <h2>{{ title }}</h2>
          <button
            v-if="!hideClose"
            type="button"
            class="icon-button"
            aria-label="关闭窗口"
            :disabled="busy"
            @click="emit('close')"
          >
            ×
          </button>
        </header>
        <div class="dialog-body"><slot /></div>
        <footer v-if="$slots.footer" class="dialog-footer">
          <slot name="footer" />
        </footer>
      </div>
    </dialog>
  </Teleport>
</template>

<style scoped>
.dialog {
  position: fixed;
  inset: var(--dialog-top, 0px) 0 var(--dialog-bottom, 0px);
  margin: auto;
  box-sizing: border-box;
  height: fit-content;
  overflow: hidden;
  border: 0;
  padding: 0;
  border-radius: 12px;
  width: min(520px, calc(100% - 32px));
  max-height: min(85dvh, calc(var(--dialog-height, 100dvh) - 24px));
  color: var(--ink, #203447);
  box-shadow: 0 20px 90px #112a3840;
}
.dialog::backdrop {
  background: #122a3e66;
  backdrop-filter: blur(3px);
}
.dialog-content {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  max-height: min(85dvh, calc(var(--dialog-height, 100dvh) - 24px));
  padding: 24px;
}
.dialog-body {
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  overflow-wrap: anywhere;
  scrollbar-gutter: stable;
}
.dialog-heading,
.dialog-footer {
  flex-shrink: 0;
}
.dialog-heading h2 {
  min-width: 0;
  overflow-wrap: anywhere;
}
.dialog-heading {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 22px;
}
.dialog-heading h2 {
  font-size: 17px;
  margin: 0;
  font-weight: 620;
}
.dialog-heading .icon-button {
  align-self: flex-start;
  margin: -4px -6px 0 0;
}
.dialog-footer {
  display: flex;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 22px;
}
@media (max-width: 560px) {
  .dialog-content {
    padding: 20px;
  }
  .dialog-heading {
    margin-bottom: 18px;
  }
}
/* Standalone editors retain the accessible dialog name and native focus scope. */
.dialog.dialog-window-content,
.dialog-window-content .dialog-content {
  width: 100%;
  height: var(--dialog-height, 100dvh);
  max-height: var(--dialog-height, 100dvh);
  max-width: 100%;
  border-radius: 0;
  box-shadow: none;
}
.dialog-window-content .dialog-content {
  padding: 0;
}
.dialog-window-content .dialog-body {
  flex: 1;
  padding: 16px;
}
.dialog-window-content .dialog-footer {
  margin-top: 0;
  padding: 10px 16px 12px;
  border-top: 1px solid #edf1f2;
}
.dialog-window-content .dialog-footer :deep(.button-primary) {
  flex: 1;
}
.dialog-window-content .dialog-body,
.dialog-window-content .dialog-footer {
  padding-inline: max(16px, (100% - 680px) / 2);
}
</style>
