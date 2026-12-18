<script setup lang="ts">
import type { BillDraft, summarizeDrafts } from './billDrafts'
import FormControl from '@t-box/ui-kit/FormControl.vue'
import { ref, watch } from 'vue'
import { calculateAmount } from './amountExpression'
import { formatMoney } from './format'

const props = defineProps<{
  rows: BillDraft[]
  active: number
  summary: ReturnType<typeof summarizeDrafts>
  categoryLabel: (id: string) => string
  categoryPath: (id: string) => string
}>()
defineEmits<{ select: [index: number], include: [index: number, value: boolean] }>()
const list = ref<HTMLElement>()
watch(() => props.active, () => {
  list.value?.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' })
}, { flush: 'post' })
function categoryText(row: BillDraft) {
  return !row.type ? '收支待选' : row.category ? props.categoryPath(row.category) : '分类待选'
}
function amountLabel(row: BillDraft) {
  const { amount } = calculateAmount(row.amount)
  if (!amount) {
    return '金额待填'
  }
  return (row.type === 'income' ? '+' : row.type === 'expense' ? '−' : '') + '¥' + formatMoney(amount)
}
</script>

<template>
  <section class="review" aria-label="核对识别结果">
    <div class="totals" aria-live="polite">
      <strong>已选 {{ summary.count }} / {{ rows.length }} 笔</strong>
      <template v-if="!summary.incomplete">
        <span class="expense">支出 ¥{{ formatMoney(summary.expense) }}</span>
        <span class="income">收入 ¥{{ formatMoney(summary.income) }}</span>
      </template>
      <span v-else>请补全金额和收支类型</span>
    </div>
    <div ref="list" class="draft-list">
      <div
        v-for="(row, i) in rows"
        :key="i"
        class="draft-row"
        :class="{ current: i === active }"
      >
        <label>
          <FormControl
            type="checkbox"
            :model-value="row.included"
            :aria-label="`保存第 ${i + 1} 笔`"
            @update:model-value="$emit('include', i, $event)"
          />
        </label>
        <button
          type="button"
          :aria-current="i === active"
          :aria-label="`编辑第 ${i + 1} 笔，${row.note}，${categoryText(row)}，${amountLabel(row)}`"
          @click="$emit('select', i)"
        >
          <span class="info">
            <b>{{ i + 1 }}. {{ row.note || (row.category ? categoryLabel(row.category) : '未填备注') }}</b>
            <small>{{ row.date || '日期待填' }} · {{ categoryText(row) }}</small>
          </span>
          <strong :class="row.type">{{ amountLabel(row) }}</strong>
        </button>
      </div>
    </div>
    <small>正在编辑第 {{ active + 1 }} 笔，{{ rows[active]?.included ? '取消勾选可跳过该笔' : '该笔不会保存' }}</small>
  </section>
</template>

<style scoped>
.review {
  margin: 0 0 16px;
  min-width: 0;
  font-size: 13px;
}
.totals {
  display: flex;
  flex-wrap: wrap;
  gap: 5px 14px;
  align-items: baseline;
}
.totals strong {
  margin-right: auto;
}
.draft-list {
  overflow: auto;
  overscroll-behavior: contain;
  max-height: min(29dvh, 190px);
  margin: 10px 0 7px;
  border: 1px solid #dce5e7;
  border-radius: 12px;
}
.draft-row {
  display: flex;
  align-items: stretch;
  border-left: 3px solid transparent;
}
.draft-row + .draft-row {
  border-top: 1px solid #e4ebee;
}
.current {
  background: #edf8f6;
  border-left-color: #137b72;
}
.draft-row label {
  display: grid;
  place-items: center;
  width: 40px;
  cursor: pointer;
}
.draft-row button {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex: 1;
  min-width: 0;
  padding: 9px 10px 9px 0;
  background: transparent;
  text-align: left;
  color: inherit;
  border: none;
  font-size: inherit;
}
.draft-row button:focus-visible {
  outline: 2px solid var(--focus-border);
  outline-offset: -2px;
}
.info {
  display: grid;
  gap: 3px;
  min-width: 0;
}
.info small {
  overflow-wrap: anywhere;
}
.draft-row strong {
  flex-shrink: 0;
}
.info b {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
small {
  color: var(--muted);
  font-size: 12px;
}
.income {
  color: var(--income);
}
.expense {
  color: var(--expense);
}
</style>
