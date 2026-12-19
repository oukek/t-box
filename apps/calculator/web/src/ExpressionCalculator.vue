<script setup lang="ts">
import type { CalculationInput, CalculationResult } from '@t-box/calculator-contracts'
import {
  calculate,
  evaluateExpression,
  formatNumber,
} from '@t-box/calculator-contracts'
import { AppIcon } from '@t-box/ui-kit'
import FormControl from '@t-box/ui-kit/FormControl.vue'
import { editFormula, vFormulaInput } from '@t-box/ui-kit/formulaInput'
import { computed, nextTick, onMounted, ref, watch } from 'vue'

const props = defineProps<{
  scientific: boolean
  focusOnOpen?: boolean
  lastAnswer: string
  copyResult: (value: string) => Promise<boolean>
  initialExpression?: string
  initialAngle?: string
  initialAns?: string
  revision: number
}>()
const emit = defineEmits<{
  draft: [fields: Record<string, string>]
  calculated: [input: CalculationInput, result: CalculationResult]
}>()
const expression = ref('')
const angle = ref<'deg' | 'rad'>('deg')
const ans = ref('0')
const error = ref('')
const completed = ref(false)
const completedResult = ref('0')
const input = ref<HTMLTextAreaElement>()
const copied = ref(false)
const copying = ref(false)
let editVersion = 0
const editing = { completed: () => completed.value ? completedResult.value : undefined }
function placeCaret() {
  const field = input.value
  if (field) {
    field.focus({ preventScroll: true })
    field.setSelectionRange(field.value.length, field.value.length)
  }
}
onMounted(() => {
  if (props.focusOnOpen) {
    placeCaret()
  }
})
watch(
  () => [
    props.initialExpression,
    props.initialAngle,
    props.initialAns,
    props.revision,
  ],
  () => {
    expression.value = props.initialExpression ?? ''
    angle.value = props.initialAngle === 'rad' ? 'rad' : 'deg'
    ans.value = props.initialAns ?? props.lastAnswer
    typed()
    if (props.initialExpression && props.revision > 1) {
      void nextTick(placeCaret)
    }
  },
  { immediate: true },
)
watch(() => props.lastAnswer, (value) => {
  if (!completed.value && !props.initialAns && (!expression.value || !/ans/i.test(expression.value) || editVersion === 1)) {
    ans.value = value
  }
})
watch([expression, angle, ans], () => {
  emit('draft', { expression: expression.value, angle: angle.value, ans: ans.value })
}, { immediate: true })
const preview = computed(() => {
  if (completed.value) {
    return completedResult.value
  }
  if (!expression.value.trim()) {
    return '0'
  }
  try {
    return formatNumber(
      evaluateExpression(expression.value, angle.value, Number(ans.value)),
    )
  } catch {
    return '—'
  }
})
const keys = [
  ['AC', 'clear'],
  ['⌫', 'backspace'],
  ['%', '%'],
  ['÷', '÷'],
  ['7', '7'],
  ['8', '8'],
  ['9', '9'],
  ['×', '×'],
  ['4', '4'],
  ['5', '5'],
  ['6', '6'],
  ['−', '−'],
  ['1', '1'],
  ['2', '2'],
  ['3', '3'],
  ['+', '+'],
  ['±', 'negate'],
  ['0', '0'],
  ['.', '.'],
  ['=', 'equals'],
]
const functions = [
  ['sin', 'sin('],
  ['cos', 'cos('],
  ['tan', 'tan('],
  ['x²', '^2'],
  ['√', 'sqrt('],
  ['ln', 'ln('],
  ['log', 'log('],
  ['xʸ', '^'],
  ['π', 'π'],
  ['e', 'e'],
  ['(', '('],
  [')', ')'],
  ['ANS', 'ANS'],
  ['n!', '!'],
  ['1/x', 'reciprocal'],
]
async function insert(value: string) {
  if (value === 'equals') {
    run()
    return
  }
  const field = input.value
  const source = expression.value
  const base = completed.value ? completedResult.value : source
  let start = field?.selectionStart ?? source.length
  let end = field?.selectionEnd ?? start
  if (completed.value || value === 'clear') {
    start = end = source.length
  }
  if (value === 'clear' || value === 'reciprocal' || value === 'negate') {
    const prefix = value === 'negate' ? '-(' : '1/('
    const next = value === 'clear' ? '' : prefix + base + ')'
    if (next.length > 2000) {
      return
    }
    expression.value = next
    start = end = !base && next ? next.length - 1 : next.length
  } else {
    const edit = editFormula({ value: source, start, end }, value, editing.completed())
    if (edit.value.length > 2000) {
      return
    }
    expression.value = edit.value
    start = edit.start
    end = edit.end
  }
  typed()
  await nextTick()
  field?.setSelectionRange(start, end)
}

function calculation() {
  const request: CalculationInput = {
    kind: props.scientific ? 'scientific' : 'basic',
    values: { expression: expression.value, angle: angle.value, ans: ans.value },
  }
  return { request, result: calculate(request) }
}
function confirm({ request, result }: ReturnType<typeof calculation>) {
  if (completed.value) {
    return
  }
  emit('calculated', request, result)
  ans.value = result.items[0]!.value
  completedResult.value = ans.value
  completed.value = true
  const end = expression.value.length
  input.value?.setSelectionRange(end, end)
}
function run() {
  error.value = ''
  if (completed.value || copying.value) {
    return
  }
  try {
    confirm(calculation())
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '计算失败'
  }
}
async function copyPreview() {
  if (copying.value || preview.value === '—' || !expression.value.trim()) {
    return
  }
  const version = editVersion
  const pending = completed.value ? undefined : calculation()
  copying.value = true
  try {
    if (await props.copyResult(preview.value)) {
      if (pending) {
        if (editVersion === version) {
          confirm(pending)
        } else {
          emit('calculated', pending.request, pending.result)
        }
      }
      copied.value = editVersion === version
    }
  } catch {
    if (editVersion === version) {
      error.value = '未能复制结果'
    }
  } finally {
    copying.value = false
  }
}
function onKey(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229 || !['Enter', '='].includes(event.key)) {
    return
  }
  event.preventDefault()
  if (!event.repeat) {
    run()
  }
}
function typed() {
  editVersion++
  copied.value = false
  completed.value = false
  error.value = ''
}
</script>

<template>
  <div class="calc-expression">
    <div class="calc-display">
      <div class="calc-display-meta">
        <span>{{ scientific ? "科学计算" : "基础计算" }}</span>
        <div
          v-if="scientific"
          class="calc-angle"
          aria-label="角度模式"
        >
          <button
            v-for="mode in ['deg', 'rad'] as const"
            :key="mode"
            :aria-pressed="angle === mode"
            @click="
              angle = mode;
              typed();
            "
          >
            {{ mode.toUpperCase() }}
          </button>
        </div>
        <span v-else>数学表达式</span>
      </div>
      <FormControl
        :ref="(el) => { input = (el as { $el?: HTMLTextAreaElement } | null)?.$el }"
        v-model="expression"
        v-formula-input="editing"
        multiline
        flat
        aria-label="计算公式"
        placeholder="0"
        rows="2"
        maxlength="2000"
        spellcheck="false"
        autocapitalize="off"
        @input="typed"
        @keydown="onKey"
      />
      <output
        class="calc-display-result"
        aria-live="polite"
      >
        <span>=</span>
        <strong>{{ preview }}</strong>
        <button
          v-if="expression.trim() && preview !== '—'"
          type="button"
          class="calc-copy"
          :aria-label="copied ? '已复制' : '复制计算结果'"
          :disabled="copying"
          @click="copyPreview"
        >
          <AppIcon :name="copied ? 'check' : 'copy'" :size="17" />
        </button>
      </output>
    </div>
    <p
      v-if="error"
      class="calc-error"
      role="alert"
    >
      {{ error }}
    </p>
    <div
      v-if="scientific"
      class="calc-function-keys"
      @mousedown.prevent
    >
      <button
        v-for="[label, value] in functions"
        :key="label"
        @click="insert(value!)"
      >
        {{ label }}
      </button>
    </div>
    <div
      v-else
      class="calc-basic-utilities"
      @mousedown.prevent
    >
      <button
        v-for="key in ['(', ')', 'ANS']"
        :key="key"
        @click="insert(key)"
      >
        {{ key }}
      </button>
    </div>
    <div class="calc-number-keys" @mousedown.prevent>
      <button
        v-for="[label, value] in keys"
        :key="value"
        :class="{
          operator: ['÷', '×', '−', '+'].includes(label!),
          equals: value === 'equals',
          clear: value === 'clear',
        }"
        :aria-label="
          value === 'backspace'
            ? '退格'
            : value === 'clear'
              ? '清空公式'
              : value === 'equals'
                ? '计算结果'
                : label
        "
        @click="insert(value!)"
      >
        <AppIcon
          v-if="value === 'backspace'"
          name="left"
          :size="21"
        /><template
          v-else
        >
          {{ label }}
        </template>
      </button>
    </div>
    <p class="calc-keyboard-hint">
      本地计算 · Enter 计算 · ANS 使用上次结果
    </p>
  </div>
</template>
