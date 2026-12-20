<script setup lang="ts">
import type { AppClient } from '@t-box/app-sdk'
import type { Tool } from '../drawing/document'
import type { Editor } from '../drawing/editor'
import FileTrigger from '@t-box/ui-kit/FileTrigger.vue'
import { computed, ref } from 'vue'
import Glyph from './Glyph.vue'

const props = defineProps<{ client: AppClient, editor: Editor }>()
const emit = defineEmits<{ files: [File[]], notify: [string], style: [] }>()
const { tool } = props.editor
const basics: [Tool, string][] = [
  ['select', '选择 V'],
  ['hand', '移动画布 H'],
  ['pen', '画笔 P'],
  ['marker', '荧光笔 M'],
  ['erase', '橡皮擦 E'],
]
const shapes: [Tool, string][] = [
  ['rect', '矩形 R'],
  ['pill', '起止框'],
  ['ellipse', '椭圆 O'],
  ['diamond', '判断 D'],
  ['triangle', '三角形'],
  ['database', '数据库'],
  ['line', '直线 L'],
  ['frame', '画框 F'],
]
const more: [Tool, string][] = [
  ['arrow', '箭头 A'],
  ['connect', '连接节点 C'],
  ['text', '文字 T'],
  ['note', '便签 N'],
]
const panel = ref(false)
const activeShape = computed(() => shapes.find((s) => s[0] === tool.value))
function select(t: Tool) {
  panel.value = false
  props.editor.choose(t)
}
</script>

<template>
  <div
    v-if="panel"
    class="popup-dismiss"
    @pointerdown.stop="panel = false"
  />
  <div
    class="tools"
    role="toolbar"
    aria-label="绘图工具"
  >
    <button
      v-for="[name, title] in basics"
      :key="name"
      :title="title"
      :aria-label="title"
      :aria-pressed="tool === name"
      @click="select(name)"
    >
      <Glyph :name="name" />
    </button>
    <i />
    <button
      title="形状与画框"
      aria-label="形状与画框"
      :aria-pressed="!!activeShape || panel"
      @click="panel = !panel"
    >
      <Glyph :name="activeShape?.[0] ?? 'shapes'" />
    </button>
    <button
      v-for="[name, title] in more"
      :key="name"
      :title="title"
      :aria-label="title"
      :aria-pressed="tool === name"
      @click="select(name)"
    >
      <Glyph :name="name" />
    </button>
    <FileTrigger
      :select="client.files.selectLocal"
      accept="image/png,image/jpeg,image/webp"
      :sources="['photos', 'files']"
      title="添加图片"
      aria-label="添加图片"
      @files="emit('files', $event)"
      @error="emit('notify', $event)"
    ><Glyph name="image" /></FileTrigger>
    <i />
    <button
      title="绘图样式"
      aria-label="绘图样式"
      @click="emit('style')"
    >
      <span class="paint" :style="{ background: editor.style.color }" />
    </button>
  </div>
  <div v-if="panel" class="shapes pop">
    <button
      v-for="[name, title] in shapes"
      :key="name"
      :aria-pressed="tool === name"
      @click="select(name)"
    >
      <Glyph :name="name" /> {{ title }}
    </button>
  </div>
</template>

<style scoped>
.tools,
.shapes {
  position: absolute;
  z-index: 3;
  background: #fff;
  border: 1px solid #152d4018;
  box-shadow:
    0 3px 14px #112c4310,
    0 1px 3px #112c4308;
  border-radius: 15px;
}
.tools {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 5px;
  left: 50%;
  top: 14px;
  transform: translateX(-50%);
  max-width: calc(100% - 20px);
  overflow: auto;
  scrollbar-width: none;
}
.tools::-webkit-scrollbar {
  display: none;
}
.tools i {
  width: 1px;
  flex: none;
  height: 19px;
  background: #dfe8e7;
  margin: 0 3px;
}
.tools button,
.shapes button {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 35px;
  min-width: 36px;
  border-radius: 9px;
  gap: 7px;
}
.tools button {
  flex: none;
}
.paint {
  width: 17px;
  height: 17px;
  border-radius: 50%;
  box-shadow:
    0 0 0 2px white,
    0 0 0 3px #b7c7c8;
}
.shapes {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  padding: 7px;
  width: 252px;
  top: 70px;
  left: 50%;
  transform: translateX(-50%);
  gap: 4px;
}
.shapes button {
  font-size: 13px;
  justify-content: flex-start;
  padding-left: 9px;
}
.tools button[aria-pressed='true'],
.shapes button[aria-pressed='true'] {
  background: #dbf3ef;
  color: #08796f;
}
@media (hover: hover) {
  .tools button:hover,
  .shapes button:hover {
    background: #f0f6f5;
    color: #08796f;
  }
}
@container (max-width:540px) {
  .tools {
    top: auto;
    bottom: max(10px, env(safe-area-inset-bottom));
    border-radius: 16px;
  }
  .tools button {
    min-width: 37px;
    height: 38px;
  }
  .shapes {
    top: auto;
    bottom: calc(72px + env(safe-area-inset-bottom));
  }
}
</style>
