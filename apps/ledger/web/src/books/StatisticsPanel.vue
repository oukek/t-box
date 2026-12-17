<script setup lang="ts">
import type {
  LedgerStatistics,
  StatisticPeriod,
} from '@t-box/ledger-contracts'
import type { FinanceEvent } from './booksApi'
import { trendPoints } from '@t-box/ui-kit/charts/data'
import DonutChart from '@t-box/ui-kit/charts/DonutChart.vue'
import TrendChart from '@t-box/ui-kit/charts/TrendChart.vue'
import DateSheetField from '@t-box/ui-kit/DateSheetField.vue'
import Disclosure from '@t-box/ui-kit/Disclosure.vue'
import SheetSelect from '@t-box/ui-kit/SheetSelect.vue'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import {
  difference,
  formatMoney,
  fromCents,
  localDate,
  toCents,
} from '../bills/format'
import { booksApi } from './booksApi'
import { bookState } from './bookStore'
import { categoryDistribution, categoryTrend } from './categoryStatistics'

const props = defineProps<{ ledgerId: string, debtEnabled: boolean }>()
const period = ref<StatisticPeriod>('month')
const value = ref(localDate().slice(0, 7))
const stats = ref<LedgerStatistics>()
const error = ref('')
const loading = ref(false)
const events = ref<FinanceEvent[]>([])
const detailStart = ref('')
const detailEnd = ref('')
const page = ref(1)
const total = ref(0)
const detailsLoading = ref(false)
const detailError = ref('')
let controller: AbortController | undefined
let detailGeneration = 0
const periods: { id: StatisticPeriod, label: string }[] = [
  { id: 'day', label: '日' },
  { id: 'month', label: '月' },
  { id: 'quarter', label: '季度' },
  { id: 'year', label: '年' },
]
const labels: Record<string, string> = {
  income: '收入',
  expense: '支出',
  lend: '借出 / 应收建立',
  borrow: '借入 / 应付建立',
  collect: '收款',
  repay: '还款',
  correction: '修正记录',
  refund: '退款',
  transfer: '账户转账',
  writeoff: '减免 / 核销',
  reimbursement: '报销',
}
const hasOrdinary = computed(
  () =>
    !props.debtEnabled ||
    (!!stats.value &&
      (toCents(stats.value.income) > 0n ||
        toCents(stats.value.expense) !== 0n)),
)
const categoryType = ref<'expense' | 'income'>('expense')
const categoryLevel = ref<'group' | 'category'>('group')
const selectedCategory = ref('')
const trendMetric = ref<'ordinary' | 'cash'>('ordinary')
const distribution = computed(() => categoryDistribution(stats.value?.categories || [], categoryType.value, categoryLevel.value))
const categoryOptions = computed(() => [{ value: '', label: '全部分类' }, ...distribution.value.map((row) => ({ value: row.category, label: row.label }))])
watch([categoryType, categoryLevel], () => {
  selectedCategory.value = ''
})
const chart = computed(() => {
  if (!selectedCategory.value) {
    return trendPoints(stats.value?.series || [], period.value, hasOrdinary.value ? trendMetric.value : 'cash')
  }
  return trendPoints(categoryTrend(stats.value, categoryType.value, categoryLevel.value, selectedCategory.value), period.value)
})
const averageExpense = computed(() => fromCents(toCents(stats.value?.expense || '0.00') / BigInt(stats.value?.series.length || 1)))
const savingsRate = computed(() => {
  const income = toCents(stats.value?.income || '0.00')
  return income > 0n ? `${(Number(toCents(stats.value?.balance || '0.00') * 1000n / income) / 10).toFixed(1)}%` : '—'
})
const categoryTotal = computed(() =>
  fromCents(
    distribution.value.reduce((sum, row) => sum + toCents(row.amount), 0n),
  ),
)
function selectPeriod(next: StatisticPeriod) {
  period.value = next
  const today = localDate()
  value.value =
    next === 'day'
      ? today
      : next === 'month'
        ? today.slice(0, 7)
        : next === 'year'
          ? today.slice(0, 4)
          : `${today.slice(0, 4)}-Q${Math.ceil(Number(today.slice(5, 7)) / 3)}`
}
async function load() {
  controller?.abort()
  const current = new AbortController()
  controller = current
  loading.value = true
  error.value = ''
  try {
    const a = await booksApi.statistics(
      props.ledgerId,
      period.value,
      value.value,
      current.signal,
    )
    if (current.signal.aborted) {
      return
    }
    stats.value = a.data
    if (!categoryOptions.value.some((option) => option.value === selectedCategory.value)) {
      selectedCategory.value = ''
    }
    detailStart.value = a.data.start
    detailEnd.value = a.data.end
    page.value = 1
    void loadDetails()
  } catch (cause) {
    if (!current.signal.aborted) {
      error.value = cause instanceof Error ? cause.message : '统计加载失败'
    }
  } finally {
    if (!current.signal.aborted) {
      loading.value = false
    }
  }
}
async function loadDetails() {
  const generation = ++detailGeneration
  detailsLoading.value = true
  detailError.value = ''
  try {
    const result = await booksApi.events(
      props.ledgerId,
      detailStart.value,
      detailEnd.value,
      page.value,
    )
    if (generation !== detailGeneration) {
      return
    }
    events.value = result.data
    total.value = result.meta.total
  } catch (cause) {
    if (generation === detailGeneration) {
      detailError.value =
        cause instanceof Error ? cause.message : '明细加载失败'
    }
  } finally {
    if (generation === detailGeneration) {
      detailsLoading.value = false
    }
  }
}
function drill(start: string, end: string) {
  page.value = 1
  detailStart.value = start
  detailEnd.value = end
  void loadDetails()
}
function allDetails() {
  if (stats.value) {
    detailStart.value = stats.value.start
    detailEnd.value = stats.value.end
    page.value = 1
    void loadDetails()
  }
}
watch([period, value, () => props.ledgerId, () => bookState.revision], load, {
  immediate: true,
})
onBeforeUnmount(() => {
  controller?.abort()
  detailGeneration++
})
</script>

<template>
  <section class="statistics-panel">
    <header class="statistics-toolbar">
      <h2 class="sr-only">账本统计</h2>
      <DateSheetField
        v-model="value"
        :mode="period === 'day' ? 'date' : period"
        label="选择统计期间"
        compact
      />
      <div
        class="segmented-control"
        role="group"
        aria-label="统计周期"
      >
        <button
          v-for="item in periods"
          :key="item.id"
          :class="{ active: period === item.id }"
          :aria-pressed="period === item.id"
          @click="selectPeriod(item.id)"
        >
          {{ item.label }}
        </button>
      </div>
    </header>
    <p
      v-if="error"
      class="form-error"
      role="alert"
    >
      {{ error }}<button class="text-button" @click="load">重试</button>
    </p>
    <p
      v-if="loading"
      class="statistics-loading"
      role="status"
    >正在汇总…</p>
    <template v-else-if="stats && !error">
      <section class="statistics-card statistics-overview">
        <div class="statistics-range">
          {{ stats.start }} — {{ stats.end
          }}<span>{{
            hasOrdinary ? `${stats.count} 笔收支` : "资金流汇总"
          }}</span>
        </div>
        <div class="statistics-totals">
          <article>
            <span>{{ hasOrdinary ? "期间收入" : "资金流入" }}</span><strong class="income">{{
              formatMoney(hasOrdinary ? stats.income : stats.cashIn)
            }}</strong>
          </article>
          <article>
            <span>{{ hasOrdinary ? "净支出" : "资金流出" }}</span><strong>{{
              formatMoney(hasOrdinary ? stats.expense : stats.cashOut)
            }}</strong>
          </article>
          <article class="statistics-balance">
            <span>{{ hasOrdinary ? "收支结余" : "资金净流入" }}</span><strong>{{
              formatMoney(hasOrdinary ? stats.balance : stats.cashNet)
            }}</strong>
          </article>
        </div>
        <span class="statistics-unit">单位：人民币元 ·
          {{ hasOrdinary ? "不含借还本金" : "借还本金计入资金流" }}</span>
      </section>
      <p
        v-if="
          hasOrdinary && (Number(stats.refunded) || Number(stats.reimbursed))
        "
        class="feature-hint"
      >
        原始支出 {{ stats.grossExpense }} 元 · 本期退款 {{ stats.refunded }} 元
        · 报销到账
        {{ stats.reimbursed }}
        元。按实际到账日期抵减净支出，跨期到账可能使本期净支出为负。
      </p>
      <section class="statistics-card">
        <header class="statistics-card-heading"><h3>资金概览</h3><small>截至所选期末</small></header>
        <div class="statistics-totals">
          <article><span>资金账户余额</span><strong>¥ {{ stats.accountCount ? formatMoney(stats.accountBalance || '0.00') : '—' }}</strong><small>{{ stats.accountCount || 0 }} 个已记资金账户，含期初与余额核对</small></article>
          <article><span>日均净支出</span><strong>¥ {{ formatMoney(averageExpense) }}</strong><small>按所选期间全部天数计算</small></article>
          <article><span>结余率</span><strong>{{ savingsRate }}</strong><small>收支结余 ÷ 收入；无收入时不计算</small></article>
        </div>
        <p class="feature-hint">账户余额仅涵盖已登记账户；账单未指定账户时不会计入账户余额。应收应付单独展示，不直接当作可用资金。</p>
        <p v-if="stats.comparison" class="feature-hint">与上一等长期间（{{ stats.comparison.start }} 至 {{ stats.comparison.end }}）相比：收入变化 ¥ {{ formatMoney(difference(stats.income, stats.comparison.income)) }}，净支出变化 ¥ {{ formatMoney(difference(stats.expense, stats.comparison.expense)) }}。</p>
        <p v-if="stats.budget" class="feature-hint">本月总预算 ¥ {{ formatMoney(stats.budget.amount) }} · 已用净支出 ¥ {{ formatMoney(stats.budget.spent) }} · {{ toCents(stats.budget.spent) > toCents(stats.budget.amount) ? '超出' : '剩余' }} ¥ {{ formatMoney(fromCents(toCents(stats.budget.amount) > toCents(stats.budget.spent) ? toCents(stats.budget.amount) - toCents(stats.budget.spent) : toCents(stats.budget.spent) - toCents(stats.budget.amount))) }}</p>
      </section>
      <div
        v-if="debtEnabled || Number(stats.currentReceivable)"
        class="statistics-card debt-statistics"
      >
        <div class="statistics-debt-balances">
          <article>
            <span>当前剩余应收</span><strong class="income">¥ {{ formatMoney(stats.currentReceivable) }}</strong><small>截至今天 · 含往来与待报销</small>
          </article>
          <article>
            <span>当前剩余应付</span><strong>¥ {{ formatMoney(stats.currentPayable) }}</strong><small>截至今天 · 账本欠别人</small>
          </article>
        </div>
        <div class="table-scroll">
          <table class="book-table">
            <caption>
              所选期间的往来余额
            </caption>
            <thead>
              <tr>
                <th>方向</th>
                <th>期初</th>
                <th>期末</th>
                <th>期间变动</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th>应收</th>
                <td>{{ formatMoney(stats.openingReceivable) }}</td>
                <td>{{ formatMoney(stats.closingReceivable) }}</td>
                <td>
                  {{
                    formatMoney(
                      difference(
                        stats.closingReceivable,
                        stats.openingReceivable,
                      ),
                    )
                  }}
                </td>
              </tr>
              <tr>
                <th>应付</th>
                <td>{{ formatMoney(stats.openingPayable) }}</td>
                <td>{{ formatMoney(stats.closingPayable) }}</td>
                <td>
                  {{
                    formatMoney(
                      difference(stats.closingPayable, stats.openingPayable),
                    )
                  }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <section v-if="hasOrdinary" class="statistics-card statistics-filter-bar">
        <SheetSelect
          v-model="categoryType"
          label="收支类型"
          :options="[{ value: 'expense', label: '支出' }, { value: 'income', label: '收入' }]"
        />
        <SheetSelect
          v-model="categoryLevel"
          label="分类层级"
          :options="[{ value: 'group', label: '大类统计' }, { value: 'category', label: '小类统计' }]"
        />
        <SheetSelect
          v-model="selectedCategory"
          label="趋势分类"
          :options="categoryOptions"
        />
        <SheetSelect
          v-if="!selectedCategory"
          v-model="trendMetric"
          label="趋势口径"
          :options="[{ value: 'ordinary', label: '收支趋势' }, { value: 'cash', label: '资金流趋势' }]"
        />
      </section>
      <div class="statistics-charts" :class="{ single: !hasOrdinary }">
        <section class="statistics-card">
          <header class="statistics-card-heading">
            <h3>{{ selectedCategory ? categoryOptions.find((option) => option.value === selectedCategory)?.label + "趋势" : hasOrdinary && trendMetric === "ordinary" ? "收支趋势" : "资金流趋势" }}</h3>
            <small>{{
              period === "year"
                ? "按月"
                : period === "quarter"
                  ? "每 7 天"
                  : "按日"
            }}</small>
          </header>
          <TrendChart
            :points="chart"
            :income-label="selectedCategory || hasOrdinary && trendMetric === 'ordinary' ? '收入' : '流入'"
            :expense-label="selectedCategory || hasOrdinary && trendMetric === 'ordinary' ? '支出' : '流出'"
            @select="drill"
          />
        </section>
        <section v-if="hasOrdinary" class="statistics-card">
          <header class="statistics-card-heading">
            <h3>{{ categoryLevel === "group" ? "大类" : "小类" }}占比</h3>
            <div
              class="segmented-control"
              role="group"
              aria-label="分类占比类型"
            >
              <button
                :class="{ active: categoryType === 'expense' }"
                :aria-pressed="categoryType === 'expense'"
                @click="categoryType = 'expense'"
              > 支出</button><button
                :class="{ active: categoryType === 'income' }"
                :aria-pressed="categoryType === 'income'"
                @click="categoryType = 'income'"
              >
                收入
              </button>
            </div>
          </header>
          <div class="category-total-heading">
            <span>{{ categoryType === "expense" ? "支出" : "收入" }}合计</span><strong>¥ {{ formatMoney(categoryTotal) }}</strong>
          </div>
          <DonutChart
            :rows="distribution.filter((row) => Number(row.amount) > 0)"
            :label="categoryType === 'expense' ? '支出' : '收入'"
          />
          <p
            v-if="distribution.some((row) => Number(row.amount) < 0)"
            class="feature-hint"
          >
            饼图仅展示正净额；负净额退款分类：{{
              distribution
                .filter((row) => Number(row.amount) < 0)
                .map((row) => row.label + " " + row.amount + " 元")
                .join("、")
            }}。
          </p>
        </section>
      </div>
      <section v-if="hasOrdinary" class="statistics-card">
        <h3>{{ categoryLevel === 'group' ? '大类' : '小类' }}明细</h3>
        <div class="table-scroll"><table class="book-table"><thead><tr><th>分类</th><th>净额</th><th>笔数</th><th>趋势</th></tr></thead>
          <tbody><tr v-for="row in distribution" :key="row.category"><th>{{ row.label }}</th><td>¥ {{ formatMoney(row.amount) }}</td><td>{{ row.count }}</td><td><button class="text-button" @click="selectedCategory = row.category">查看趋势</button></td></tr></tbody>
        </table></div><p v-if="!distribution.length" class="muted">所选期间没有分类记录。</p>
      </section>
      <Disclosure v-if="hasOrdinary" class="statistics-card statistics-cash">
        <template #summary>
          <span>资金流</span><small>净流入</small><strong>¥ {{ formatMoney(stats.cashNet) }}</strong>
        </template>
        <div class="cash-flow-values">
          <span>流入<strong>¥ {{ formatMoney(stats.cashIn) }}</strong></span><span>流出<strong>¥ {{ formatMoney(stats.cashOut) }}</strong></span>
        </div>
        <p class="muted">
          借还本金计入资金流，不计入普通收支；补录往来不产生资金流。
        </p>
      </Disclosure>
      <section class="statistics-card statistics-details">
        <header class="book-section-heading">
          <div>
            <h3>期间全部事件</h3>
            <small>{{ detailStart }} 至 {{ detailEnd }} · {{ total }} 条事件</small>
          </div>
          <button class="text-button" @click="allDetails">查看整个期间</button>
        </header>
        <p
          v-if="detailError"
          class="form-error"
          role="alert"
        >
          {{ detailError }}
        </p>
        <p v-else-if="detailsLoading">正在读取明细…</p>
        <div v-else>
          <article
            v-for="event in events"
            :key="event.id"
            class="event-row"
          >
            <div>
              <b>{{ labels[event.kind] || event.kind }}</b><time>{{ event.date }}</time>
              <p>{{ event.note || "无备注" }}</p>
            </div>
            <div class="event-amounts">
              <span v-if="Number(event.income)">收入 {{ formatMoney(event.income) }}</span><span v-if="Number(event.expense)">支出 {{ formatMoney(event.expense) }}</span><span v-if="Number(event.inflow)">流入 {{ formatMoney(event.inflow) }}</span><span v-if="Number(event.outflow)">流出 {{ formatMoney(event.outflow) }}</span><span v-if="Number(event.receivableChange)">应收变动 {{ formatMoney(event.receivableChange) }}</span><span v-if="Number(event.payableChange)">应付变动 {{ formatMoney(event.payableChange) }}</span>
            </div>
          </article>
          <p v-if="!events.length" class="muted">这个期间没有记录。</p>
        </div>
        <footer v-if="total > 20" class="pagination">
          <span>第 {{ page }} / {{ Math.ceil(total / 20) }} 页</span>
          <div>
            <button
              class="button button-secondary"
              :disabled="page === 1 || detailsLoading"
              @click="
                page--;
                loadDetails();
              "
            > 上一页</button><button
              class="button button-secondary"
              :disabled="page * 20 >= total || detailsLoading"
              @click="
                page++;
                loadDetails();
              "
            >
              下一页
            </button>
          </div>
        </footer>
        <p class="muted stats-footnote">
          分类筛选只影响上方图表；这里展示所选日期内全部事件。修改或撤销以原发生日期修正统计。
        </p>
      </section>
    </template>
  </section>
</template>
