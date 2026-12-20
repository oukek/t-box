<script setup lang="ts">
import type { Direction, Fragment } from './document'
import type { Editor } from './editor'
import FormControl from '@t-box/ui-kit/FormControl.vue'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import BlockShape from './BlockShape.vue'
import { isLabel, uuid } from './document'
import { center, clamp, fullBounds, routed } from './geometry'
import { gestures } from './gesture'
import Graph from './Graph.vue'
import { handleKey } from './keyboard'
import Paper from './Paper.vue'

const props = defineProps<{ editor: Editor, images: Record<string, string> }>()
const emit = defineEmits<{
  notify: [string]
  save: []
  newBoard: []
  copy: []
  files: [File[]]
  text: [string]
  menu: []
}>()
const el = ref<HTMLElement>()
const input = ref<{ $el: HTMLTextAreaElement }>()
const editor = props.editor
const { doc, tool, selected, item, selectedItems, editing, editingText, edge } = editor
const g = gestures(editor, el, (message) => emit('notify', message))
const { stage, active, box, stroke, guides, space, connector, viewport, snap } = g
const cursor = computed(() =>
  active.value?.type === 'pan'
    ? 'grabbing'
    : space.value || tool.value === 'hand'
      ? 'grab'
      : tool.value === 'select'
        ? 'default'
        : tool.value === 'text'
          ? 'text'
          : 'crosshair',
)
const selection = computed(() => editor.hitBox())
const handles = computed(() => {
  const b = selection.value
  if (!b || !selectedItems.value.some((b) => !b.locked) || editing.value || tool.value !== 'select') {
    return []
  }
  return (['nw', 'ne', 'sw', 'se'] as const).map((key) => ({
    key,
    x: key.includes('w') ? b.x : b.x + b.w,
    y: key.includes('n') ? b.y : b.y + b.h,
  }))
})
const additions = computed(() => {
  const b = item.value
  if (
    !b ||
    b.locked ||
    editing.value ||
    !isLabel(b) ||
    b.kind === 'frame' ||
    active.value ||
    tool.value !== 'select'
  ) {
    return []
  }
  const pad = 20 / stage.scale
  return (['left', 'up', 'right', 'down'] as Direction[]).map((key, i) => ({
    key,
    x: [b.x - pad, b.x + b.w / 2, b.x + b.w + pad, b.x + b.w / 2][i],
    y: [b.y + b.h / 2, b.y - pad, b.y + b.h / 2, b.y + b.h + pad][i],
  }))
})
const editingStyle = computed(() => {
  const b = item.value
  const mid = b ? center(b) : routed(doc.value).find((r) => r.e.id === editing.value)?.mid
  if (!mid) {
    return {}
  }
  const p = g.screen(mid)
  const w = Math.min(stage.width - 24, Math.max(160, (b?.w ?? 175) * stage.scale + 6))
  const h = clamp((b?.h ?? 40) * stage.scale, 54, Math.max(60, stage.height * 0.55))
  return {
    width: w + 'px',
    height: h + 'px',
    left: clamp(p.x - w / 2, 12, stage.width - w - 12) + 'px',
    top: clamp(p.y - h / 2, 10, stage.height - h - 10) + 'px',
    fontSize: clamp((b?.size ?? 16) * stage.scale, 16, 34) + 'px',
    textAlign: b?.align ?? 'center',
  }
})
function editKey(e: KeyboardEvent) {
  e.stopPropagation()
  if (e.isComposing || e.keyCode === 229) {
    return
  }
  if (e.key === 'Escape' || (e.key === 'Enter' && !e.shiftKey)) {
    e.preventDefault()
    editor.finishText(e.key === 'Escape')
  } else if (e.key === 'Tab' && editor.tree.value && item.value) {
    e.preventDefault()
    const parent = item.value.id
    editor.finishText()
    editor.add(parent, 'right', true)
  }
}
watch(editing, async (key) => {
  if (!key) {
    return
  }
  const b = item.value
  if (b) {
    const p = g.screen(center(b))
    if (p.x < 80 || p.x > stage.width - 80 || p.y < 64 || p.y > stage.height - 88) {
      stage.x += stage.width / 2 - p.x
      stage.y += stage.height / 2 - p.y
    }
  }
  await nextTick()
  input.value?.$el.focus({ preventScroll: true })
  input.value?.$el.select()
})
function key(e: KeyboardEvent) {
  handleKey(e, editor, g, {
    save: () => emit('save'),
    newBoard: () => emit('newBoard'),
    copy: () => emit('copy'),
  })
}
function release() {
  space.value = false
}
const copyMarker = 'ark:board-selection:' + uuid()
function copySelection(e: ClipboardEvent) {
  if (!e.clipboardData || !selectedItems.value.length || document.querySelector('dialog[open]') ||
    editing.value || (e.target as Element)?.closest?.('input,textarea,[contenteditable]') || window.getSelection()?.toString()) {
    return
  }
  e.preventDefault()
  editor.copyItems()
  // Never copy the editable document or hidden image data to an external app.
  e.clipboardData.setData('text/plain', selectedItems.value.map((item) => item.text).filter(Boolean).join('\n') || '画板图形')
  e.clipboardData.setData('application/x-ark-board-selection', copyMarker)
}
function paste(e: ClipboardEvent) {
  if (
    document.querySelector('dialog[open]') ||
    editing.value ||
    (e.target as Element)?.closest?.('input,textarea')
  ) {
    return
  }
  const files = Array.from(e.clipboardData?.files ?? [])
  const text = e.clipboardData?.getData('text/plain')
  if (files.length) {
    e.preventDefault()
    editor.model.value = undefined
    emit('files', files)
  } else if (editor.model.value && e.clipboardData?.getData('application/x-ark-board-selection') === copyMarker) {
    e.preventDefault()
    editor.pasteItems()
  } else if (text) {
    e.preventDefault()
    emit('text', text)
  }
}
function drop(e: DragEvent) {
  const files = Array.from(e.dataTransfer?.files ?? [])
  if (files.length) {
    emit('files', files)
  } else if (e.dataTransfer?.getData('text/plain')) {
    emit('text', e.dataTransfer.getData('text/plain'))
  }
}
let observer: ResizeObserver
onMounted(() => {
  g.measure(true)
  observer = new ResizeObserver(() => g.measure())
  observer.observe(el.value!)
  window.addEventListener('keydown', key)
  window.addEventListener('keyup', release)
  window.addEventListener('blur', release)
  window.addEventListener('paste', paste)
  window.addEventListener('copy', copySelection)
})
onBeforeUnmount(() => {
  observer?.disconnect()
  window.removeEventListener('keydown', key)
  window.removeEventListener('keyup', release)
  window.removeEventListener('blur', release)
  window.removeEventListener('paste', paste)
  window.removeEventListener('copy', copySelection)
})
function place(f: Fragment, fit = true, title?: string) {
  const old = doc.value.blocks.length
  const centerPoint = g.world({ x: stage.width / 2, y: stage.height / 2 })
  if (old && fit) {
    const board = fullBounds(doc.value)
    const add = fullBounds(f)
    centerPoint.x = board.x + board.w + 80 + add.w / 2
    centerPoint.y = board.y + add.h / 2
  }
  const pasted = editor.place(f, centerPoint, title)
  if (pasted && fit) {
    g.fitAll(pasted.blocks.length === doc.value.blocks.length ? undefined : fullBounds(pasted))
  }
}
defineExpose({ place, fit: g.fitAll, zoom: g.zoom, stage, snap })
</script>

<template>
  <div
    ref="el"
    class="canvas"
    tabindex="-1"
    :style="{ cursor }"
    @dragover.prevent
    @drop.prevent="drop"
    @contextmenu.prevent="emit('menu')"
  >
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="100%"
      height="100%"
      aria-label="可编辑画布"
      role="application"
      @pointerdown="g.down"
      @pointermove="g.move"
      @pointerup="g.up($event)"
      @pointercancel="g.up($event, true)"
      @lostpointercapture="g.up($event, true)"
      @wheel="g.wheel"
    >
      <Paper
        :paper="doc.paper"
        :background="doc.background"
        :x="stage.x"
        :y="stage.y"
        :scale="stage.scale"
      />
      <g :transform="'translate(' + stage.x + ' ' + stage.y + ') scale(' + stage.scale + ')'">
        <Graph
          :doc="doc"
          :images="images"
          :selected="selected"
          :editing="editing"
          interactive
          :viewport="viewport"
        />
        <BlockShape
          v-if="stroke"
          :b="stroke"
          pointer-events="none"
        />
        <g
          pointer-events="none"
          fill="none"
          stroke="#119d8d"
          :stroke-width="1.5 / stage.scale"
        >
          <rect
            v-if="box"
            v-bind="box"
            :width="box.w"
            :height="box.h"
            fill="#37baa6"
            fill-opacity=".1"
          />
          <rect
            v-if="selection && !editing"
            :x="selection.x"
            :y="selection.y"
            :width="selection.w"
            :height="selection.h"
            :stroke-dasharray="item?.locked ? '5 4' : undefined"
            rx="2"
          />
          <line
            v-if="connector"
            :x1="connector.a.x"
            :y1="connector.a.y"
            :x2="connector.b.x"
            :y2="connector.b.y"
            stroke-dasharray="5 5"
          />
          <line
            v-if="guides.x != null"
            :x1="guides.x"
            :x2="guides.x"
            :y1="viewport.y"
            :y2="viewport.y + viewport.h"
            stroke="#db5b93"
          />
          <line
            v-if="guides.y != null"
            :y1="guides.y"
            :y2="guides.y"
            :x1="viewport.x"
            :x2="viewport.x + viewport.w"
            stroke="#db5b93"
          />
        </g>
        <g
          v-for="p in handles"
          :key="p.key"
          :transform="'translate(' + p.x + ' ' + p.y + ') scale(' + 1 / stage.scale + ')'"
          :data-handle="p.key"
          :style="{ cursor: p.key + '-resize' }"
        >
          <rect
            width="20"
            height="20"
            x="-10"
            y="-10"
            fill="transparent"
          />
          <rect
            width="9"
            height="9"
            x="-4.5"
            y="-4.5"
            rx="2"
            fill="white"
            stroke="#118c80"
            stroke-width="1.5"
          />
        </g>
        <g
          v-if="item && handles.length"
          data-handle="rotate"
          :transform="
            'translate('
              + (item.x + item.w)
              + ' '
              + item.y
              + ') scale('
              + 1 / stage.scale
              + ') translate(18 -18)'
          "
          style="cursor: grab"
        >
          <circle
            r="10"
            fill="white"
            stroke="#75ada9"
          />
          <path
            d="M4 0a4 4 0 1 1-3-4l3 2m0-4v4H0"
            fill="none"
            stroke="#08796f"
            stroke-width="1.4"
          />
        </g>
        <g
          v-for="p in additions"
          :key="p.key"
          :data-plus="p.key"
          :transform="'translate(' + p.x + ' ' + p.y + ') scale(' + 1 / stage.scale + ')'"
          style="cursor: crosshair"
        >
          <title>点击添加节点，拖向其他节点连线</title>
          <circle r="11" fill="#087e72" />
          <path
            d="M-5 0H5M0-5V5"
            stroke="white"
            stroke-width="1.8"
          />
        </g>
      </g>
    </svg>
    <FormControl
      v-if="editing"
      ref="input"
      v-model="editingText"
      class="inline-editor"
      multiline
      flat
      :style="editingStyle"
      :maxlength="edge ? 120 : 4000"
      :aria-label="edge ? '连线文字' : '编辑文字'"
      @blur="editor.finishText()"
      @keydown="editKey"
    />
  </div>
</template>

<style scoped>
.canvas {
  position: absolute;
  inset: 0;
  user-select: none;
  -webkit-user-select: none;
  overflow: hidden;
  touch-action: none;
  overscroll-behavior: contain;
}
.canvas > svg {
  display: block;
  touch-action: none;
}
.inline-editor {
  position: absolute;
  z-index: 4;
  border: 2px solid #149383;
  box-shadow: 0 4px 18px #2249411c;
  background: #fff;
  color: #21403f;
  border-radius: 8px;
  padding: 9px;
  resize: none;
  line-height: 1.35;
  outline: none;
  user-select: text;
  -webkit-user-select: text;
  cursor: text;
}
</style>
