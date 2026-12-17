<script setup lang="ts">
import type { ComponentPublicInstance } from 'vue'
import type { DialogViewRuntime } from '../runtime/XlosDialogRuntime'
import { computed, inject, onMounted, provide } from 'vue'
import { handleDialogCancel } from '../native/dialogCancel'
import { dialogScopeKey } from '../native/dialogScope'
import { useDialog } from '../native/useDialog'

const props = defineProps<{ request: DialogViewRuntime }>()
const options = computed(() => props.request.state.opts)
const modal = computed(() => options.value.mask !== false)
const scope = inject(dialogScopeKey, undefined)
const visible = computed(() => modal.value || !scope || scope.enabled.value || scope.visible.value)
const position = computed(() => options.value.position ?? (modal.value ? 'center' : 'topRight'))
const { dialog, closed, target } = useDialog(() => modal.value)
function attachSurface(node: Element | ComponentPublicInstance | null) {
  dialog.value = node instanceof HTMLDialogElement ? node : undefined
}
function attachContent(node: Element | ComponentPublicInstance | null) {
  props.request.setElement(node)
}
provide('uuid', props.request.state.uuid)
const listeners = computed(() => {
  const declared = (props.request.component as { emits?: string[] | Record<string, unknown> }).emits
  const names = new Set([
    ...(Array.isArray(declared) ? declared : Object.keys(declared ?? {})),
    ...props.request.listeners.keys(),
  ])
  names.delete('close')
  return {
    ...Object.fromEntries([...names].map((name) => [name, (...args: unknown[]) => props.request.emit(name, ...args)])),
    close: () => props.request.close(),
  }
})
const contentAnimation = computed(() => options.value.animName ?? (modal.value ? 'bounce' : 'fade'))
const maskAnimation = computed(() => options.value.maskAnimName ?? 'fade')
const panelStyle = computed(() => ({
  width: options.value.width,
  maxWidth: options.value.maxWidth ? `min(100%, ${options.value.maxWidth})` : undefined,
  height: options.value.height,
  maxHeight: options.value.maxHeight ? `min(100%, ${options.value.maxHeight})` : undefined,
  borderRadius: options.value.borderRadius,
}))
function cancelFromKeyboard(event: Event) {
  handleDialogCancel(event, dialog.value, !props.request.state.isShowing, () => void props.request.close())
}
let checkingMask = false
async function dismissFromMask() {
  if (options.value.maskClose === false || checkingMask || !props.request.state.isShowing) {
    return
  }
  checkingMask = true
  try {
    if (await options.value.onMaskClose?.() !== false) {
      await props.request.close()
    }
  } finally {
    checkingMask = false
  }
}
let contentLeft = false
let maskLeft = false
function finishLeave(part: 'content' | 'mask') {
  if (part === 'content') {
    contentLeft = true
  } else {
    maskLeft = true
  }
  if (contentLeft && (maskLeft || !modal.value)) {
    props.request.finish()
  }
}
let contentEntered = false
let maskEntered = false
function finishEnter(part: 'content' | 'mask') {
  if (part === 'content') {
    contentEntered = true
  } else {
    maskEntered = true
  }
  if (contentEntered && (maskEntered || !modal.value)) {
    props.request.opened()
  }
}
onMounted(() => {
  props.request.mount()
  if (!props.request.state.isShowing) {
    props.request.finish()
  }
})
</script>

<template>
  <Teleport :to="target || 'body'">
    <component
      :is="modal ? 'dialog' : 'aside'"
      v-show="visible"
      :ref="attachSurface"
      data-managed-dialog
      class="dialog-request-surface"
      :class="['position-' + position, { 'dialog-request-nonmodal': !modal, 'dialog-request-scoped': !!target }]"
      :aria-label="options.title || '弹窗'"
      @cancel="cancelFromKeyboard"
      @close="closed"
      @keydown.esc="!modal && request.close()"
    >
      <Transition
        v-if="modal"
        :name="maskAnimation"
        appear
        @after-enter="finishEnter('mask')"
        @after-leave="finishLeave('mask')"
      >
        <div
          v-if="request.state.isShowing"
          class="dialog-request-mask"
          :style="{ backgroundColor: options.maskBgColor }"
          aria-hidden="true"
          @click="dismissFromMask"
        />
      </Transition>
      <Transition
        :name="contentAnimation"
        appear
        @after-enter="finishEnter('content')"
        @after-leave="finishLeave('content')"
      >
        <section
          v-if="request.state.isShowing"
          class="dialog-request-panel"
          :style="panelStyle"
        >
          <header v-if="options.title || !options.hideClose" class="dialog-request-heading">
            <h2 v-if="options.title">{{ options.title }}</h2>
            <button
              v-if="!options.hideClose"
              type="button"
              class="icon-button"
              aria-label="关闭窗口"
              @click="request.close()"
            >×</button>
          </header>
          <div class="dialog-request-body">
            <component
              :is="request.component"
              :ref="attachContent"
              v-bind="request.state.props"
              v-on="listeners"
            />
          </div>
        </section>
      </Transition>
    </component>
  </Teleport>
</template>

<style scoped>
.dialog-request-surface {
  position: fixed;
  inset: var(--dialog-top, 0px) 0 var(--dialog-bottom, 0px);
  padding: 12px;
  margin: 0;
  border: 0;
  width: auto;
  height: auto;
  max-width: none;
  max-height: none;
  background: transparent;
  color: var(--ink, #203447);
  overflow: hidden;
}
.dialog-request-surface[open],
.dialog-request-nonmodal {
  display: grid;
  grid-template: minmax(0, 1fr) / minmax(0, 1fr);
  justify-items: center;
  align-items: center;
}
.dialog-request-surface::backdrop {
  background: transparent;
}
.dialog-request-surface.dialog-request-scoped {
  position: absolute;
  inset: 0;
}
.dialog-request-nonmodal {
  pointer-events: none;
}
.dialog-request-nonmodal:not(.dialog-request-scoped) {
  z-index: 60;
}
.dialog-request-mask {
  position: absolute;
  inset: 0;
  background: #122a3e66;
  pointer-events: auto;
}
.dialog-request-panel {
  position: relative;
  display: flex;
  flex-direction: column;
  width: min(520px, 100%);
  max-width: 100%;
  max-height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  border-radius: 12px;
  background: var(--app-background, #fff);
  box-shadow: 0 20px 65px #112a3840;
  pointer-events: auto;
}
.dialog-request-heading {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 20px 8px;
}
.dialog-request-heading h2 {
  min-width: 0;
  margin: 0;
  font-size: 17px;
  overflow-wrap: anywhere;
}
.dialog-request-heading button {
  margin-inline-start: auto;
}
.dialog-request-body {
  min-height: 0;
  padding: 16px 20px 20px;
  overflow: auto;
  overscroll-behavior: contain;
}
.position-right {
  justify-items: end;
  align-items: stretch;
  padding: 0;
}
.position-right .dialog-request-panel {
  width: min(420px, 100%);
  border-radius: 0;
}
.position-topLeft,
.position-topRight,
.position-menuBarRight {
  align-items: start;
}
.position-menuBarRight:not(.dialog-request-scoped) {
  padding-top: calc(56px + env(safe-area-inset-top));
}
.position-bottomLeft,
.position-bottomRight {
  align-items: end;
}
.position-topRight,
.position-bottomRight,
.position-menuBarRight {
  justify-items: end;
}
.position-topLeft,
.position-bottomLeft {
  justify-items: start;
}
:is(
  .fade-enter-active,
  .fade-leave-active,
  .bounce-enter-active,
  .bounce-leave-active,
  .fade-down-enter-active,
  .fade-down-leave-active,
  .fade-right-enter-active,
  .fade-right-leave-active,
  .slide-right-enter-active,
  .slide-right-leave-active
) {
  transition:
    opacity 180ms ease,
    transform 220ms cubic-bezier(0.2, 0.75, 0.25, 1);
}
.bounce-enter-active {
  transition-timing-function: cubic-bezier(0.18, 0.8, 0.34, 1.16);
}
:is(
  .fade-enter-from,
  .fade-leave-to,
  .bounce-enter-from,
  .bounce-leave-to,
  .fade-down-enter-from,
  .fade-down-leave-to,
  .fade-right-enter-from,
  .fade-right-leave-to
) {
  opacity: 0;
}
.bounce-enter-from,
.bounce-leave-to {
  transform: scale(0.94);
}
.fade-down-enter-from,
.fade-down-leave-to {
  transform: translateY(-14px);
}
.fade-right-enter-from,
.fade-right-leave-to {
  transform: translateX(14px);
}
.slide-right-enter-from,
.slide-right-leave-to {
  transform: translateX(100%);
}
@media (prefers-reduced-motion: reduce) {
  .dialog-request-panel,
  .dialog-request-mask {
    transition: none !important;
    animation: none !important;
  }
}
</style>
