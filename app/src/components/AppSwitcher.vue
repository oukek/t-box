<script setup lang="ts">
import { AppIcon } from '@t-box/ui-kit'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

const props = defineProps<{ compact?: boolean }>()
const panel = ref<HTMLElement>()
const trigger = ref<HTMLButtonElement>()
const nativePopover = typeof HTMLElement.prototype.showPopover === 'function'
const opened = ref(false)
const viewport = ref({ w: innerWidth, h: innerHeight })
const storageKey = 'tbox.app-switcher-position'
const position = ref<{ x: number, y: number }>()
const docked = computed(() => props.compact && !position.value)
let drag: { id: number, x: number, y: number, left: number, top: number, moved: boolean } | undefined
let suppressClick = false
const clamp = (n: number, max: number) => Math.max(0, Math.min(n, max))
const space = computed(() => ({ x: Math.max(1, viewport.value.w - 62), y: Math.max(1, viewport.value.h - 62) }))
const bubbleStyle = computed(() => position.value && ({
  left: (8 + position.value.x * space.value.x) + 'px',
  top: (8 + position.value.y * space.value.y) + 'px',
  bottom: 'auto',
}))
const anchor = ref<DOMRect>()
const panelStyle = computed(() => {
  const rect = anchor.value
  if (!rect) {
    return
  }
  const { w, h } = viewport.value
  const above = rect.top > h - rect.bottom
  return {
    left: Math.max(8, Math.min(rect.left, w - Math.min(272, w - 24) - 8)) + 'px',
    top: above ? 'auto' : (rect.bottom + 5) + 'px',
    bottom: above ? (h - rect.top + 5) + 'px' : 'auto',
    maxHeight: Math.max(48, (above ? rect.top : h - rect.bottom) - 14) + 'px',
  }
})
function resize() {
  viewport.value = { w: innerWidth, h: innerHeight }
  close()
}
onMounted(() => {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
    if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
      position.value = { x: clamp(saved.x, 1), y: clamp(saved.y, 1) }
    }
  } catch { /* Storage is optional. */ }
  window.addEventListener('resize', resize)
})
function start(event: PointerEvent) {
  if (event.button !== 0 || drag || !trigger.value) {
    return
  }
  suppressClick = false
  const rect = trigger.value.getBoundingClientRect()
  drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: rect.left, top: rect.top, moved: false }
  trigger.value.setPointerCapture(event.pointerId)
}
function move(event: PointerEvent) {
  if (event.pointerId !== drag?.id || !drag) {
    return
  }
  const dx = event.clientX - drag.x
  const dy = event.clientY - drag.y
  if (!drag.moved && Math.hypot(dx, dy) < 5) {
    return
  }
  if (!drag.moved) {
    close()
    drag.moved = true
  }
  position.value = { x: clamp((drag.left + dx - 8) / space.value.x, 1), y: clamp((drag.top + dy - 8) / space.value.y, 1) }
}
function end(event: PointerEvent) {
  if (!drag || drag.id !== event.pointerId) {
    return
  }
  // Safari can coalesce pointer moves. Use the final finger position for docking.
  if (drag.moved && event.type === 'pointerup') {
    move(event)
  }
  suppressClick = drag.moved
  if (drag.moved) {
    // Returning to the handle should not require hitting the exact leftmost pixel.
    if (props.compact && position.value && position.value.x * space.value.x <= 16) {
      position.value = undefined
    }
    try {
      if (position.value) {
        localStorage.setItem(storageKey, JSON.stringify(position.value))
      } else {
        localStorage.removeItem(storageKey)
      }
    } catch { /* Keep the session position. */ }
  }
  drag = undefined
}
function activate(event: MouseEvent) {
  if (!suppressClick || event.detail === 0) {
    show()
  }
  suppressClick = false
}
function show() {
  anchor.value = trigger.value?.getBoundingClientRect()
  if (nativePopover) {
    panel.value?.showPopover()
  } else {
    opened.value = true
  }
}
let timer: ReturnType<typeof setTimeout> | undefined
function cancelHide() {
  clearTimeout(timer)
}
function hover(event: PointerEvent) {
  cancelHide()
  if (!drag && event.pointerType === 'mouse') {
    show()
  }
}
function leave(event: PointerEvent) {
  if (event.pointerType === 'mouse') {
    timer = setTimeout(() => {
      if (!panel.value?.contains(document.activeElement)) {
        close()
      }
    }, 220)
  }
}
function close() {
  cancelHide()
  if (nativePopover) {
    panel.value?.hidePopover()
  }
  opened.value = false
}
defineExpose({ close, bounds: () => trigger.value?.getBoundingClientRect() })
onBeforeUnmount(() => {
  cancelHide()
  window.removeEventListener('resize', resize)
})
</script>

<template>
  <button
    ref="trigger"
    class="switch-bubble"
    :class="{ 'switch-bubble--docked': docked }"
    type="button"
    aria-label="切换应用"
    aria-haspopup="dialog"
    aria-controls="app-switch-panel"
    :aria-expanded="opened"
    :style="bubbleStyle"
    @pointerdown="start"
    @pointermove="move"
    @lostpointercapture="end"
    @pointerup="end"
    @pointercancel="end"
    @click="activate"
    @pointerenter="hover"
    @pointerleave="leave"
  >
    <AppIcon name="copy" :size="docked ? 14 : 21" />
  </button>
  <div
    v-if="!nativePopover && opened"
    class="switch-backdrop"
    @pointerdown="close"
  />
  <section
    v-show="nativePopover || opened"
    id="app-switch-panel"
    ref="panel"
    :popover="nativePopover ? 'auto' : undefined"
    role="dialog"
    aria-label="已打开的应用"
    class="switch-panel"
    :class="{ fallback: !nativePopover }"
    :style="panelStyle"
    @keydown.esc.stop="close()"
    @toggle="opened = panel?.matches(':popover-open') ?? false"
    @pointerenter="cancelHide"
    @pointerleave="leave"
  >
    <header><strong>已打开的应用</strong><button aria-label="收起列表" @click="close()"><AppIcon name="close" :size="16" /></button></header>
    <slot />
  </section>
</template>

<style scoped>
.switch-bubble,
.switch-panel {
  left: max(10px, env(safe-area-inset-left));
  position: fixed;
}
.switch-bubble {
  touch-action: none;
  user-select: none;
  bottom: calc(16% + env(safe-area-inset-bottom));
  z-index: 8;
  display: grid;
  place-items: center;
  padding: 0;
  width: 46px;
  height: 46px;
  border-radius: 16px;
  border: 1px solid #fff9;
  color: white;
  background: #29394def;
  box-shadow: 0 3px 14px #11243c38;
  cursor: pointer;
}
/* A full-size floating control covers the lower-left keypad and form actions.
   Keep the default handle against the edge while a full-screen app is active. */
.switch-bubble--docked {
  top: max(calc(env(safe-area-inset-top) + 64px), 27dvh);
  left: env(safe-area-inset-left, 0px);
  bottom: auto;
  width: 24px;
  height: 48px;
  border-left: 0;
  border-radius: 0 12px 12px 0;
  background: #35475ad9;
  box-shadow: 1px 2px 6px #11243c21;
}
.switch-panel {
  inset: auto auto calc(16% + env(safe-area-inset-bottom) + 52px) max(10px, env(safe-area-inset-left));
  margin: 0;
  width: min(272px, calc(100vw - 24px));
  max-height: 65dvh;
  overflow: auto;
  padding: 8px 12px;
  border: 1px solid #dbe1e8;
  border-radius: 18px;
  background: #fafbfe;
  color: #243247;
  box-shadow: 0 10px 40px #10203438;
}
.switch-backdrop {
  position: fixed;
  inset: 0;
  z-index: 9;
}
.switch-panel.fallback {
  z-index: 10;
}
.switch-panel header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-left: 4px;
  font-size: 13px;
}
.switch-panel header button {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  background: none;
  border: 0;
  cursor: pointer;
  color: #657488;
}
</style>
