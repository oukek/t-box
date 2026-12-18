<script setup lang="ts">
import FormControl from '@t-box/ui-kit/FormControl.vue'
import { ref } from 'vue'
import BillImagePicker from './BillImagePicker.vue'

defineProps<{ preview?: string, disabled: boolean }>()
defineEmits<{ select: [file: File], remove: [], error: [] }>()
const description = defineModel<string>({ required: true })
const input = ref<{ $el: HTMLTextAreaElement }>()
defineExpose({ focus: () => input.value?.$el.focus() })
</script>

<template>
  <div class="form-field">
    <template v-if="preview">
      <span class="field-label">账单图片</span>
      <img
        :src="preview"
        alt="待识别的账单图片"
        class="receipt-preview"
      >
    </template>
    <template v-else>
      <label class="field-label" for="bill-description">收支描述</label>
      <FormControl
        id="bill-description"
        ref="input"
        v-model="description"
        multiline
        :rows="5"
        maxlength="2000"
        placeholder="可以一次写多笔，例如：早餐花了 12 元，收到稿费 500 元"
        :disabled="disabled"
      />
    </template>
    <div class="receipt-actions">
      <button
        v-if="preview"
        type="button"
        class="text-button"
        :disabled="disabled"
        @click="$emit('remove')"
      >移除图片</button>
      <BillImagePicker
        v-else
        :disabled="disabled"
        @select="$emit('select', $event)"
        @error="$emit('error')"
      >选择账单图片</BillImagePicker>
      <span>{{ preview ? '图片将作为账单附件' : '核对后再保存' }}</span>
    </div>
  </div>
</template>

<style scoped>
#bill-description {
  width: 100%;
  font-size: 16px;
  line-height: 1.75;
  padding: 12px;
  resize: vertical;
}
.receipt-preview {
  display: block;
  width: 100%;
  max-height: 38dvh;
  object-fit: contain;
  border-radius: 10px;
  background: #f3f6f6;
}
.receipt-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 6px;
  font-size: 12px;
  color: var(--muted);
}
.receipt-actions .button {
  min-height: 36px;
  padding: 7px 12px;
  font-size: 13px;
}
</style>
