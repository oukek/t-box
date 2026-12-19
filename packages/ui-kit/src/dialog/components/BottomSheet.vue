<script setup lang="ts">
import AppIcon from '../../AppIcon.vue'
import { handleDialogCancel } from '../native/dialogCancel'
import { useDialog } from '../native/useDialog'

defineOptions({ inheritAttrs: false })

const props = defineProps<{
  open: boolean
  title: string
  busy?: boolean
  /** The enclosing window provides the visible title, drag region and close control. */
  windowContent?: boolean
  fullHeight?: boolean
  compact?: boolean
  desktopModal?: boolean
  bottom?: boolean
}>()
const emit = defineEmits<{ close: [], opened: [] }>()
const { dialog, closed, target } = useDialog(() => props.open, { opened: () => emit('opened') })
</script>

<template>
  <!-- Keep the dialog outside field labels so backdrop clicks cannot activate their trigger. -->
  <Teleport :to="target || 'body'">
    <dialog
      ref="dialog"
      v-bind="$attrs"
      class="sheet-dialog"
      :class="{ 'sheet-window-content': windowContent, 'sheet-full-height': fullHeight, 'sheet-compact': compact, 'sheet-desktop-modal': desktopModal, 'sheet-bottom': bottom }"
      :aria-label="title"
      @cancel="
        (event) => handleDialogCancel(event, dialog, busy, () => emit('close'))
      "
      @close="closed"
      @click.stop="(event) => event.target === dialog && !busy && emit('close')"
    >
      <header v-if="!windowContent" class="sheet-heading">
        <h2>{{ title }}</h2>
        <button
          class="icon-button"
          type="button"
          aria-label="关闭选择面板"
          :disabled="busy"
          @click="emit('close')"
        >
          <AppIcon name="close" :size="20" />
        </button>
      </header>
      <div class="sheet-body">
        <slot />
      </div>
      <footer v-if="$slots.footer" class="sheet-footer">
        <slot name="footer" />
      </footer>
    </dialog>
  </Teleport>
</template>

<style scoped>
.sheet-dialog {
  position: fixed;
  inset: var(--dialog-top, 0px) 0 var(--dialog-bottom, 0px);
  margin: auto;
  height: fit-content;
  box-sizing: border-box;
  width: min(560px, calc(100% - 32px));
  max-width: 100%;
  max-height: calc(
    var(--dialog-height, 100dvh) - max(24px, var(--tbox-content-safe-top, env(safe-area-inset-top))) -
      env(safe-area-inset-bottom)
  );
  padding: 0;
  border: 0;
  border-radius: 14px;
  background: #fff;
  color: var(--ink);
  box-shadow: 0 16px 60px #20344726;
  overflow: hidden;
}
.sheet-dialog[open] {
  display: flex;
  flex-direction: column;
  animation: sheet-enter 0.2s ease-out;
}
.sheet-dialog::backdrop {
  background: #20344742;
}
.sheet-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 13px 22px 12px;
  flex-shrink: 0;
}
.sheet-heading h2 {
  font-size: 16px;
  font-weight: 600;
  margin: 0;
}
.sheet-body {
  padding: 4px 22px 22px;
  overflow: auto;
  overscroll-behavior: contain;
  min-height: 0;
}
.sheet-footer {
  padding: 15px 22px 18px;
  border-top: 1px solid #edf1f2;
  display: flex;
  gap: 12px;
  align-items: center;
  justify-content: flex-end;
  flex-shrink: 0;
}
.sheet-footer :deep(.button) {
  min-height: 42px;
}
.sheet-footer :deep(.button-primary) {
  flex: 1;
}
@media (max-width: 760px) {
  .sheet-full-height {
    width: 100%;
    height: var(--dialog-height, 100dvh);
    max-height: var(--dialog-height, 100dvh);
    padding: var(--tbox-content-safe-top, env(safe-area-inset-top)) env(safe-area-inset-right)
      env(safe-area-inset-bottom) env(safe-area-inset-left);
    border-radius: 0;
  }
}
.sheet-full-height .sheet-body {
  flex: 1;
}
.sheet-compact .sheet-heading {
  padding: 8px 16px;
  gap: 8px;
}
.sheet-compact .sheet-heading h2 {
  font-size: 15px;
}
.sheet-compact .sheet-body {
  padding: 4px 16px 16px;
}
.sheet-compact .sheet-footer {
  padding: 10px 16px 12px;
  gap: 8px;
}
.sheet-compact :deep(.form-field) {
  margin-top: 14px;
  font-size: 12px;
}
.sheet-compact :deep(.field-label) {
  margin-bottom: 6px;
  font-size: 12px;
}
.sheet-compact :deep(.form-field > input) {
  min-height: 42px;
  padding: 8px 10px;
  font-size: 14px;
}
.sheet-compact :deep(.amount-field) {
  margin: 18px 0;
}
.sheet-compact :deep(.amount-input-wrap input) {
  font-size: 28px;
}
.sheet-compact :deep(.amount-input-wrap > span) {
  font-size: 19px;
}
.sheet-compact :deep(.category-field) {
  margin-bottom: 14px;
}
.sheet-compact :deep(.form-type-control label) {
  padding: 8px;
}
.sheet-compact :deep(.category-add-toggle) {
  font-size: 12px;
  margin-top: 6px;
}
.sheet-compact :deep(.form-error) {
  margin-top: 12px;
}
@media (max-width: 760px) {
  /* Avoid automatic input zoom on iOS while keeping labels and spacing compact. */
  .sheet-compact :deep(.form-field > input) {
    font-size: 16px;
  }
}
@keyframes sheet-enter {
  from {
    opacity: 0;
    transform: translateY(5px);
  }
  to {
    transform: translateY(0);
  }
}
@media (prefers-reduced-motion: reduce) {
  .sheet-dialog[open] {
    animation: none;
  }
}
@media (min-width: 761px) {
  .sheet-dialog {
    width: min(560px, calc(100% - 48px));
    max-height: min(85dvh, calc(var(--dialog-height, 100dvh) - 32px));
    border-radius: 12px;
  }
  .sheet-desktop-modal .sheet-heading {
    padding: 14px 20px;
    border-bottom: 1px solid #edf1f2;
  }
  .sheet-desktop-modal .sheet-body {
    padding: 16px 20px 20px;
  }
}
.sheet-dialog.sheet-window-content {
  width: 100%;
  height: var(--dialog-height, 100dvh);
  max-height: var(--dialog-height, 100dvh);
  border-radius: 0;
  box-shadow: none;
  animation: none;
}
.sheet-window-content .sheet-body {
  flex: 1;
  padding-top: 16px;
}
.sheet-window-content .sheet-body,
.sheet-window-content .sheet-footer {
  padding-inline: max(16px, (100% - 680px) / 2);
}
</style>

<style scoped>
.sheet-dialog.sheet-bottom {
  inset: auto 0 var(--dialog-bottom, 0px);
  width: min(560px, 100%);
  margin: 0 auto;
  border-radius: 22px 22px 0 0;
  padding-bottom: env(safe-area-inset-bottom);
  animation: source-sheet-enter 0.2s ease-out;
}
.sheet-bottom .sheet-heading {
  padding-top: 22px;
}
.sheet-bottom::before {
  content: '';
  position: absolute;
  top: 9px;
  left: calc(50% - 18px);
  width: 36px;
  height: 4px;
  border-radius: 4px;
  background: #d4dedf;
}
@keyframes source-sheet-enter {
  from {
    transform: translateY(30px);
    opacity: 0;
  }
  to {
    transform: translateY(0);
    opacity: 1;
  }
}
@media (prefers-reduced-motion: reduce) {
  .sheet-dialog.sheet-bottom {
    animation: none;
  }
}
</style>
