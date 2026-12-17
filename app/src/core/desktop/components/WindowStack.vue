<script setup lang="ts">
import type { AppWindow } from '../windows/windowWorkspace'
import { onMounted, onUnmounted, useTemplateRef } from 'vue'
import { removeWindow } from '../../app-runtime/frameRetirement'
import { hasWindowBar } from '../../viewport'
import { useWindowInteractions } from '../windows/useWindowInteractions'
import ApplicationWindow from './ApplicationWindow.vue'

const props = defineProps<{
  windows: AppWindow[]
  activeKey?: string
  visibleWindows: ReadonlySet<number>
  blocked: boolean
  animationAnchor: () => DOMRect | undefined
}>()
const emit = defineEmits<{ activate: [item: AppWindow], minimize: [item: AppWindow], close: [item: AppWindow] }>()
const plane = useTemplateRef<HTMLElement>('plane')
const { dragging, windowStyle, startDrag, moveWindow, endDrag, toggleMaximize } = useWindowInteractions(plane, () => props.visibleWindows)

function activateFocusedFrame() {
  // An iframe does not bubble focusin to the host. Only a frame in this stack can activate a window.
  const frame = document.activeElement
  if (!(frame instanceof HTMLIFrameElement) || !plane.value?.contains(frame)) {
    return
  }
  const id = Number(frame.closest<HTMLElement>('[data-window-id]')?.dataset.windowId)
  const item = props.windows.find((window) => window.id === id)
  if (item && props.visibleWindows.has(item.id)) {
    emit('activate', item)
  }
}

onMounted(() => window.addEventListener('blur', activateFocusedFrame))
onUnmounted(() => window.removeEventListener('blur', activateFocusedFrame))

const openedWindows = new WeakSet<Element>()
const windowAnimations = new WeakMap<Element, Animation>()
function animateWindow(element: Element, done: () => void, opening: boolean) {
  const firstOpen = !openedWindows.has(element)
  openedWindows.add(element)
  if (!element.animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches || (!opening && props.activeKey)) {
    done()
    return
  }
  const bounds = element.getBoundingClientRect()
  const anchor = props.animationAnchor()
  let transform = 'scale(.975)'
  if (anchor && !firstOpen && bounds.width && bounds.height) {
    const x = anchor.left + anchor.width / 2 - bounds.left - bounds.width / 2
    const y = anchor.top + anchor.height / 2 - bounds.top - bounds.height / 2
    transform = `translate(${x}px, ${y}px) scale(${anchor.width / bounds.width}, ${anchor.height / bounds.height})`
  }
  const full = { transform: 'none', opacity: 1 }
  const small = { transform, opacity: firstOpen ? 0.45 : 0.15 }
  const animation = element.animate(opening ? [small, full] : [full, small], {
    duration: firstOpen ? 150 : 225,
    easing: 'cubic-bezier(.25,.72,.25,1)',
    fill: 'both',
  })
  windowAnimations.set(element, animation)
  animation.finished.then(() => {
    done()
    animation.cancel()
  }, () => {})
}
function cancelWindowAnimation(element: Element) {
  windowAnimations.get(element)?.cancel()
}
</script>

<template>
  <div
    ref="plane"
    class="window-plane"
    :class="{ 'window-plane--desktop': hasWindowBar, 'window-plane--dragging': dragging }"
  >
    <TransitionGroup :css="false" @leave="removeWindow">
      <div
        v-for="item in windows"
        :key="item.id"
        style="display: contents"
      >
        <Transition
          appear
          :css="false"
          @enter="(el, done) => animateWindow(el, done, true)"
          @leave="(el, done) => animateWindow(el, done, false)"
          @enter-cancelled="cancelWindowAnimation"
          @leave-cancelled="cancelWindowAnimation"
        >
          <ApplicationWindow
            v-show="visibleWindows.has(item.id)"
            :item="item"
            :visible="visibleWindows.has(item.id)"
            :active="activeKey === item.key"
            :blocked="blocked"
            :style="windowStyle(item)"
            @activate="emit('activate', item)"
            @minimize="emit('minimize', item)"
            @close="emit('close', item)"
            @toggle-maximize="toggleMaximize(item)"
            @start-drag="(event, edge) => startDrag(event, item, edge)"
            @move-drag="moveWindow($event, item)"
            @end-drag="endDrag($event, item)"
          />
        </Transition>
      </div>
    </TransitionGroup>
  </div>
</template>
