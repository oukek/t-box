<script setup lang="ts">
import type { AppClient } from '@t-box/app-sdk'
import type { Board } from '@t-box/whiteboard-contracts'
import type { Output } from '../drawing/export'
import { Modal, SheetSelect } from '@t-box/ui-kit'
import FormControl from '@t-box/ui-kit/FormControl.vue'
import { computed, reactive, ref } from 'vue'
import { fragment } from '../drawing/document'
import { output } from '../drawing/export'
import Thumbnail from '../drawing/Thumbnail.vue'

const props = defineProps<{
  board: Board
  client: AppClient
  images: Record<string, string>
  selected: string[]
}>()
const emit = defineEmits<{ close: [], notify: [string] }>()
const busy = ref(false)
const error = ref('')
const settings = reactive({ factor: 2, padding: 24, transparent: false, selection: !!props.selected.length })
const preview = computed(() => (settings.selection ? fragment(props.board, props.selected) : props.board))
const format = ref<Output>('png')
const choices: { value: Output, label: string }[] = [
  { value: 'png', label: 'PNG 图片' },
  { value: 'copy', label: '复制为图片' },
  { value: 'share', label: '分享图片' },
  { value: 'svg', label: 'SVG 矢量图' },
  { value: 'file', label: '方舟原稿 .arkboard' },
]
async function save() {
  if (busy.value) {
    return
  }
  busy.value = true
  try {
    if (await output(props.client, format.value, props.board, props.images, props.selected, settings)) {
      emit(
        'notify',
        format.value === 'copy' ? '图片已复制' : format.value === 'share' ? '已打开分享' : '已导出',
      )
      emit('close')
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : '导出失败，请重试'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <Modal
    :open="true"
    title="导出画板"
    :busy="busy"
    @close="emit('close')"
  >
    <div class="export-form">
      <div class="preview">
        <Thumbnail
          :doc="format === 'file' ? board : preview"
          :images="images"
          :background="settings.transparent && format !== 'file' ? 'transparent' : board.background"
          :padding="settings.padding"
        />
      </div>
      <label class="field">导出方式<SheetSelect
        v-model="format"
        :options="choices"
        label="导出方式"
      /></label>
      <small v-if="format === 'file'">原稿包含整张画板的可编辑对象和所用的原图，遮挡的底图也可以被移开查看。仅分享画面请选择 PNG。</small>
      <template v-else>
        <div class="form-line">
          <label class="field">倍率<SheetSelect
            v-model="settings.factor"
            label="倍率"
            :options="[0.5, 1, 2, 3].map((value) => ({ value, label: value + '×' }))"
          /></label>
          <label class="field">留白<SheetSelect
            v-model="settings.padding"
            label="留白"
            :options="[0, 12, 24, 48].map((value) => ({ value, label: value + ' px' }))"
          /></label>
        </div>
        <div class="form-line">
          <label><FormControl v-model="settings.transparent" type="checkbox" /> 透明背景</label><label v-if="selected.length"><FormControl v-model="settings.selection" type="checkbox" /> 仅选中图形</label>
        </div>
      </template>
    </div>
    <template #footer><button
      class="btn"
      :disabled="busy"
      @click="emit('close')"
    >取消</button><button
      class="btn primary"
      :disabled="busy"
      @click="save"
    >
      {{ busy ? '正在导出…' : format === 'copy' ? '复制图片' : format === 'share' ? '分享' : '导出' }}
    </button></template>
  </Modal>
  <Modal
    :open="!!error"
    title="无法导出"
    @close="error = ''"
  ><p>{{ error }}</p></Modal>
</template>

<style scoped>
.export-form {
  display: grid;
  gap: 14px;
}
.preview {
  height: min(22vh, 154px);
  border-radius: 10px;
  border: 1px solid var(--line);
  overflow: hidden;
  background: repeating-conic-gradient(#f0f3f3 0 25%, #fff 0 50%) 0/14px 14px;
}
.field {
  flex: 1;
}
</style>
