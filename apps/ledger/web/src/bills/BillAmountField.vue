<script setup lang="ts">
import FormControl from '@t-box/ui-kit/FormControl.vue'
import { computed, ref } from 'vue'
import { runtime } from '../runtime'
import { calculateAmount, isAmountExpression } from './amountExpression'
import { formatMoney } from './format'

const props = defineProps<{ allowText: boolean, recognizing: boolean }>()
defineEmits<{ recognize: [] }>()
const amount = defineModel<string>({ required: true })
const input = ref<{ $el: HTMLInputElement }>()
const description = computed(() => !isAmountExpression(amount.value))
const calculation = computed(() => calculateAmount(amount.value))
const invalid = computed(() => Boolean(amount.value.trim() && !description.value && !calculation.value.amount))

function update(value: string) {
  if (props.allowText || isAmountExpression(value) || (description.value && value.length < amount.value.length && amount.value.includes(value))) {
    amount.value = value
  } else if (input.value) {
    // Cover composition, drag/drop and paste, including browsers without beforeinput.
    input.value.$el.value = amount.value
  }
}
function beforeInput(event: InputEvent) {
  if (!props.allowText && event.data && !event.isComposing && !isAmountExpression(event.data)) {
    event.preventDefault()
  }
}
defineExpose({ focus: () => input.value?.$el.focus() })
</script>

<template>
  <div class="amount-field">
    <label for="bill-amount" class="field-label">{{ allowText ? '金额、算式或收支描述' : '金额或算式' }} <span class="required-mark">*</span></label>
    <div class="amount-input-wrap" :class="{ 'has-description': description, 'with-recognition': allowText }">
      <span v-if="!description">¥</span>
      <FormControl
        id="bill-amount"
        ref="input"
        :model-value="amount"
        flat
        name="amount"
        type="text"
        inputmode="text"
        autocomplete="off"
        :placeholder="allowText ? '金额或收支描述' : '例如 (18.5+6.5)*2'"
        :maxlength="allowText ? 2000 : 200"
        aria-label="金额"
        :aria-invalid="invalid"
        aria-describedby="amount-preview"
        @beforeinput="beforeInput"
        @update:model-value="update"
      />
      <button
        v-if="allowText"
        type="button"
        class="recognize-text"
        :disabled="!description || recognizing"
        @click="$emit('recognize')"
      >{{ recognizing ? '识别中…' : runtime.ios ? '识别' : '智能识别' }}</button>
    </div>
    <span
      id="amount-preview"
      class="amount-preview"
      :class="{ 'amount-preview-error': invalid }"
      role="status"
    >
      <template v-if="description && (allowText || recognizing)">{{ runtime.ios ? '点击识别将提交文字到云端' : '点击识别将使用 AI 额度' }}，核对保存后才会记账。</template>
      <template v-else-if="description">暂时无法识别，请改填金额或算式。</template>
      <template v-else-if="calculation.amount">计算结果：¥ {{ formatMoney(calculation.amount) }}</template>
      <template v-else-if="amount.trim()">{{ calculation.error }}</template>
      <template v-else-if="allowText">可输入 18+6，或写「早餐花了十元，收到稿费五百元」。</template>
      <template v-else>支持 + − × ÷ 和括号，结果四舍五入到两位小数</template>
    </span>
  </div>
</template>

<style scoped>
.amount-input-wrap {
  align-items: center;
}
.amount-input-wrap :deep(input) {
  flex: 1;
  min-width: 0;
}
.amount-input-wrap.has-description :deep(input),
.amount-input-wrap.with-recognition :deep(input:placeholder-shown) {
  font-family: inherit;
  font-size: 16px;
  letter-spacing: normal;
  line-height: 2.5;
}
.recognize-text {
  flex-shrink: 0;
  min-height: 36px;
  padding: 6px 12px;
  border: 1px solid #bcded9;
  border-radius: 9px;
  color: #11675f;
  background: #ecf8f6;
  font-size: 13px;
  font-weight: 600;
}
.recognize-text:disabled {
  opacity: 0.6;
}
.recognize-text:focus-visible {
  outline: 2px solid var(--focus-border);
  outline-offset: 2px;
}
</style>
