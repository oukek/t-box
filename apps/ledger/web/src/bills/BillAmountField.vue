<script setup lang="ts">
import FormControl from '@t-box/ui-kit/FormControl.vue'
import { vFormulaInput } from '@t-box/ui-kit/formulaInput'
import { computed, ref } from 'vue'
import { calculateAmount, isAmountExpression } from './amountExpression'
import { formatMoney } from './format'

const amount = defineModel<string>({ required: true })
const input = ref<{ $el: HTMLInputElement }>()
const calculation = computed(() => calculateAmount(amount.value))
const invalid = computed(() => Boolean(amount.value.trim() && !calculation.value.amount))

function update(value: string) {
  if (isAmountExpression(value)) {
    amount.value = value
  } else if (input.value) {
    // Cover composition, drag/drop and paste, including browsers without beforeinput.
    input.value.$el.value = amount.value
  }
}
function beforeInput(event: InputEvent) {
  if (event.data && !event.isComposing && !isAmountExpression(event.data)) {
    event.preventDefault()
  }
}
defineExpose({ focus: () => input.value?.$el.focus() })
</script>

<template>
  <div class="amount-field">
    <label for="bill-amount" class="field-label">金额或算式 <span class="required-mark">*</span></label>
    <div class="amount-input-wrap">
      <span>¥</span>
      <FormControl
        id="bill-amount"
        ref="input"
        v-formula-input
        :model-value="amount"
        flat
        name="amount"
        type="text"
        inputmode="text"
        autocomplete="off"
        placeholder="例如 (18.5+6.5)*2"
        maxlength="200"
        aria-label="金额"
        :aria-invalid="invalid"
        aria-describedby="amount-preview"
        @beforeinput="beforeInput"
        @update:model-value="update"
      />
    </div>
    <span
      id="amount-preview"
      class="amount-preview"
      :class="{ 'amount-preview-error': invalid }"
      role="status"
    >
      <template v-if="calculation.amount">计算结果：¥ {{ formatMoney(calculation.amount) }}</template>
      <template v-else-if="amount.trim()">{{ calculation.error }}</template>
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
</style>
