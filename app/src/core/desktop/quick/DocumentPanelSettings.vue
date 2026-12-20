<script setup lang="ts">
import type { DocumentSize } from './documentSize'
import { Modal } from '@t-box/ui-kit'
import FormControl from '@t-box/ui-kit/FormControl.vue'
import { computed, ref } from 'vue'
import { validSize } from './documentSize'

const props = defineProps<{ title: string, defaults: DocumentSize, size?: DocumentSize }>()
const emit = defineEmits<{ change: [size?: DocumentSize], close: [] }>()
const remember = ref(!props.size)
const width = ref(String(props.size?.width ?? props.defaults.width))
const height = ref(String(props.size?.height ?? props.defaults.height))
const dimensions = computed(() => ({ width: Number(width.value), height: Number(height.value) }))
function apply() {
  if (remember.value || validSize(dimensions.value)) {
    emit('change', remember.value ? undefined : dimensions.value)
    emit('close')
  }
}
</script>

<template>
  <Modal
    :open="true"
    :title="title + ' · 打开大小'"
    @close="emit('close')"
  >
    <label class="size-setting">
      <FormControl v-model="remember" type="checkbox" />
      记住每台显示器上次的窗口大小和位置
    </label>
    <div v-if="!remember" class="dimensions">
      <label>宽度（点）
        <FormControl
          v-model="width"
          type="number"
          :min="350"
          :max="3840"
          @keydown.enter="apply"
        />
      </label>
      <label>高度（点）
        <FormControl
          v-model="height"
          type="number"
          :min="360"
          :max="2160"
          @keydown.enter="apply"
        />
      </label>
      <small>宽度可设为 350 到 3840，高度为 360 到 2160。窗口会自动适配屏幕。</small>
    </div>
    <p>下次新开快捷窗口时生效，已打开的窗口保持不变。</p>
    <template #footer>
      <button class="button" @click="emit('close')">取消</button>
      <button
        class="button primary"
        :disabled="!remember && !validSize(dimensions)"
        @click="apply"
      >保存</button>
    </template>
  </Modal>
</template>

<style scoped>
.size-setting {
  display: flex;
  align-items: center;
  gap: 8px;
}
.dimensions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  margin: 16px 0;
}
.dimensions label {
  display: grid;
  gap: 6px;
}
.dimensions small {
  grid-column: 1 / -1;
}
p,
small {
  font-size: 13px;
  color: var(--text-muted, #64748b);
  line-height: 1.6;
}
</style>
