<script setup lang="ts">
import type { AppWindow } from '../windows/windowWorkspace'
import { AppIcon } from '@t-box/ui-kit'
import { computed, provide } from 'vue'
import ApplicationSurface from '../../app-runtime/ApplicationSurface.vue'
import { fileDrag, fileDragOver, fileDragTarget, finishFileDrag } from '../../app-runtime/fileDrag'
import { applicationWindowKey } from '../../app-runtime/windowContext'
import { windowVisibleKey } from '../../app-runtime/windowResources'
import { getApplication } from '../../applications'
import { hasWindowBar } from '../../viewport'
import { useContextMenu } from '../context-menu/useContextMenu'
import WindowContent from './WindowContent.vue'

const { item, visible } = defineProps<{ item: AppWindow, visible: boolean, active: boolean, blocked: boolean }>()
const emit = defineEmits<{
  activate: []
  minimize: []
  close: []
  toggleMaximize: []
  startDrag: [event: PointerEvent, edge?: string]
  moveDrag: [event: PointerEvent]
  endDrag: [event: PointerEvent]
}>()
provide(applicationWindowKey, item.key)
provide(windowVisibleKey, () => visible)
const appName = computed(() => getApplication(item.appId)?.name)
const { showMenu } = useContextMenu()

function contextMenu(event: MouseEvent) {
  if ((event as PointerEvent).pointerType === 'touch') {
    return
  }
  showMenu(event, [
    { label: '最小化窗口', action: () => emit('minimize') },
    { label: item.layout === 'normal' ? '最大化窗口' : '还原窗口', action: () => emit('toggleMaximize') },
    { divided: true },
    { label: '关闭应用', icon: 'close', danger: true, disabled: item.closing, action: () => emit('close') },
  ], { type: 'app', data: { appId: item.appId } })
}
</script>

<template>
  <section
    :inert="!visible"
    :data-window-id="item.id"
    class="app-window"
    :data-window-bar="hasWindowBar ? 'shown' : 'hidden'"
    :class="{ expanded: item.layout === 'maximized' }"
    :aria-label="item.title || appName"
    :data-app-id="item.appId"
    :data-active="active && !blocked"
    @pointerdown.capture="emit('activate')"
    @focusin="emit('activate')"
  >
    <header
      v-if="hasWindowBar"
      class="app-window-bar"
      @pointerdown="emit('startDrag', $event)"
      @pointermove="emit('moveDrag', $event)"
      @pointerup="emit('endDrag', $event)"
      @lostpointercapture="emit('endDrag', $event)"
      @contextmenu="contextMenu"
      @dblclick="!($event.target as Element).closest('button') && emit('toggleMaximize')"
    >
      <div class="window-controls">
        <button
          class="close"
          title="关闭应用"
          aria-label="关闭应用"
          :disabled="item.closing"
          @click="emit('close')"
        ><span><AppIcon name="close" :size="10" /></span></button>
        <button
          class="minimize"
          title="最小化窗口"
          aria-label="最小化窗口"
          @click="emit('minimize')"
        ><span><svg
          width="10"
          height="10"
          viewBox="0 0 10 10"
          aria-hidden="true"
        ><path
          d="M2 5h6"
          stroke="currentColor"
          stroke-width="1.5"
        /></svg></span></button>
        <button
          class="maximize"
          :title="item.layout !== 'normal' ? '还原窗口' : '最大化窗口'"
          :aria-label="item.layout !== 'normal' ? '还原窗口' : '最大化窗口'"
          :aria-pressed="item.layout !== 'normal'"
          @click="emit('toggleMaximize')"
        ><span><svg
          width="10"
          height="10"
          viewBox="0 0 10 10"
          aria-hidden="true"
        ><path
          d="M2 5V2h3m3 3v3H5M2 2l6 6"
          fill="none"
          stroke="currentColor"
          stroke-width="1.2"
        /></svg></span></button>
      </div>
      <strong>{{ item.title || appName }}</strong>
      <small v-if="item.closeError" role="alert">{{ item.closeError }}</small>
    </header>
    <WindowContent
      :desktop="hasWindowBar"
      :visible="visible && !blocked"
      :active="active && !blocked"
    >
      <ApplicationSurface
        :destination="item.destination"
        :open-revision="item.revision"
        :embedded="hasWindowBar"
      />
    </WindowContent>
    <div
      v-if="fileDrag?.dragging && visible && !blocked && fileDrag.sourceKey !== item.key"
      class="app-file-drop-target"
      :class="{ 'accepts-file': fileDragTarget(item.appId, item.key) }"
      aria-hidden="true"
      @dragover="fileDragOver($event, item.appId, item.key)"
      @drop="finishFileDrag(item, $event)"
    />
    <template v-if="hasWindowBar && item.layout === 'normal'">
      <span
        v-for="edge in ['n', 'e', 's', 'w', 'ne', 'se', 'sw', 'nw']"
        :key="edge"
        class="window-resize"
        :class="'window-resize--' + edge"
        aria-hidden="true"
        @pointerdown="emit('startDrag', $event, edge)"
        @pointermove="emit('moveDrag', $event)"
        @lostpointercapture="emit('endDrag', $event)"
      />
    </template>
  </section>
</template>

<style scoped>
.app-file-drop-target {
  position: absolute;
  inset: 0;
  z-index: 9;
  pointer-events: auto;
}
.app-file-drop-target.accepts-file {
  box-shadow: inset 0 0 0 2px var(--accent, #307766);
}
</style>
