<script setup lang="ts">
import type { Saved } from '@t-box/todo-contracts'

import {
  localDay,
  occurs,
  period,

  seriesAt,
  shift,
} from '@t-box/todo-contracts'
import { Modal } from '@t-box/ui-kit'
import DateSheetField from '@t-box/ui-kit/DateSheetField.vue'
import { computed, ref } from 'vue'

const props = defineProps<{ records: Saved[], today: string }>()
const scope = ref('本周')
const customStart = ref(props.today)
const customEnd = ref(props.today)
const from = computed(() =>
  scope.value === '自选日期'
    ? customStart.value
    : scope.value === '本月'
      ? props.today.slice(0, 7) + '-01'
      : shift(props.today, -((new Date(props.today).getUTCDay() + 6) % 7)),
)
const end = computed(() =>
  scope.value === '自选日期' ? customEnd.value : props.today,
)
const valid = computed(
  () =>
    from.value &&
    end.value &&
    from.value <= end.value &&
    Date.parse(end.value) - Date.parse(from.value) <= 366 * 86400000,
)
const dates = computed(() => valid.value
  ? Array.from({ length: 1 + (Date.parse(end.value) - Date.parse(from.value)) / 86400000 }, (_, i) => shift(from.value, i))
  : [])
interface Detail {
  label: string
  values: string[]
  dates?: string[]
}
const detail = ref<Detail | null>(null)
const weekdays = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
const timeBands = ['00–06', '06–12', '12–18', '18–24']
const periodStates = [
  { label: '整期完成', color: '#387f85' },
  { label: '部分完成', color: '#8a80b6' },
  { label: '明确跳过', color: '#b49a73' },
  { label: '尚无勾选', color: '#a6b2c4' },
]
const analysis = computed(() => {
  const activity = timeBands.map(() => weekdays.map((): string[] => []))
  const values: Record<string, string[]> = {}
  function add(label: string, title: string) {
    (values[label] ??= []).push(title)
  }
  const inside = (d: string) =>
    valid.value && !!d && d >= from.value && d <= end.value
  const history = props.records
    .filter((r) => r.until)
    .sort((a, b) => a.until!.localeCompare(b.until!))
  const all = props.records.filter((r) => !r.until)
  const byId = new Map(all.map((r) => [r.item.id, r.item]))
  const completed = (stamp: string, title: string, kind: string) => {
    if (stamp) {
      const d = localDay(new Date(stamp))
      if (inside(d)) {
        const moment = new Date(stamp)
        activity[Math.floor(moment.getHours() / 6)]![(moment.getDay() + 6) % 7]!.push(title)
        add('完成事项', title)
        add(kind, title)
        add(d, title)
      }
    }
  }
  for (const { item: x, created } of all) {
    if (x.kind === 'task' && inside(localDay(new Date(created)))) {
      add('新增事项', x.title)
    }
    if (x.kind === 'task') {
      completed(x.done, x.title, '独立事项')
      if (!x.done && x.due && x.due < props.today) {
        add('已逾期', x.title)
      }
      if (!x.done && x.due >= props.today && x.due <= shift(props.today, 6)) {
        add('七天内截止', x.title)
      }
      if (!x.done && !x.date) {
        add('未安排日期', x.title)
      }
    } else if (x.kind === 'plan') {
      add(
        x.done ? '已结束计划' : x.paused ? '暂停计划' : '进行中计划',
        x.title,
      )
      if (x.done && inside(localDay(new Date(x.done)))) {
        add('期间结束计划', x.title)
      }
      for (const s of x.steps) {
        if (inside(localDay(new Date(s.created || created)))) {
          add('新增事项', x.title + ' · ' + s.title)
        }
        for (const stamp of Object.values(s.completions || {})) {
          completed(stamp, x.title + ' · ' + s.title, '计划子事项')
        }
        completed(s.done, x.title + ' · ' + s.title, '计划子事项')
        if (!x.paused && !x.done && !s.done && !s.date) {
          add('未安排日期', s.title)
        }
      }
    } else if (x.kind === 'period') {
      completed(x.done, x.title + ' · ' + x.scheduled, '循环期次')
    } else {
      add(x.paused ? '暂停清单' : '使用中清单', x.title)
      if (valid.value) {
        for (const day of dates.value) {
          const s = seriesAt(x, history, day)
          const p = byId.get(x.id + '_' + day)
          if (!p && !occurs(s, day)) {
            continue
          }
          const entry = p ?? period(s, day)
          const name = entry.title + ' · ' + day
          add('应有期次', name)
          add(
            entry.skipped
              ? '明确跳过'
              : entry.done
                ? '整期完成'
                : entry.steps.some((s) => s.done)
                  ? '部分完成'
                  : '尚无勾选',
            name,
          )
        }
      }
    }
  }
  return { values, activity, peak: Math.max(1, ...activity.flat().map((cell) => cell.length)) }
})
const report = computed(() => analysis.value.values)
const periodCount = computed(() => report.value['应有期次']?.length || 0)
const heatColors = ['#edf1f6', '#d5e1f2', '#a8bddf', '#708fc3', '#456599']
const trend = computed(() => {
  const counts = dates.value.map((day) => report.value[day]?.length || 0)
  const peak = Math.max(1, ...counts)
  const points = counts.map((count, i) => [counts.length === 1 ? 200 : 8 + i * 384 / (counts.length - 1), 98 - count * 86 / peak])
  return { peak, points, line: points.map((p) => p.join(',')).join(' ') }
})
const parts = computed(() => {
  const total = report.value['完成事项']?.length || 0
  let offset = 0
  return [
    { label: '独立事项', color: '#4468bc' },
    { label: '计划子事项', color: '#8273b4' },
    { label: '循环期次', color: '#337f87' },
  ].map((part) => {
    const count = report.value[part.label]?.length || 0
    const start = offset
    offset += total ? count / total * 100 : 0
    return { ...part, count, start, end: offset }
  })
})
const ring = computed(() => parts.value.some((p) => p.count)
  ? 'conic-gradient(' + parts.value.map((p) => p.color + ' ' + p.start + '% ' + p.end + '%').join(',') + ')'
  : '#e8edf3')
const workspaces = [
  { slot: 'schedule', title: '未来七天安排', labels: ['已逾期', '七天内截止', '未安排日期'] },
  { slot: 'plans', title: '计划进度', labels: ['进行中计划', '暂停计划'] },
  { slot: 'lists', title: '循环清单', labels: ['使用中清单', '暂停清单'] },
] as const

function show(label: string) {
  detail.value = { label, values: report.value[label] || [] }
}

function showDaily() {
  detail.value = { label: '每日完成量', values: [], dates: dates.value.filter((day) => report.value[day]?.length).reverse() }
}
</script>

<template>
  <section class="stat-report">
    <div class="analysis-head">
      <h2>期间分析</h2>
      <div class="switcher">
        <button
          v-for="s in ['本周', '本月', '自选日期']"
          :key="s"
          :aria-pressed="s === scope"
          :class="{ active: s === scope }"
          @click="scope = s"
        >{{ s }}</button>
      </div>
    </div>
    <div v-if="scope === '自选日期'" class="tools">
      <DateSheetField v-model="customStart" label="开始日期" /> 至
      <DateSheetField v-model="customEnd" label="结束日期" />
    </div>
    <p class="cap">
      {{ valid ? from + " 至 " + end : "请选择一年以内的日期范围" }}
    </p>
    <div v-if="valid" class="insights">
      <section class="insight">
        <header><h3>完成趋势</h3><button class="chart-link" @click="showDaily">每日明细 ›</button></header>
        <div class="trend-totals">
          <button @click="show('完成事项')"><strong>{{ report['完成事项']?.length || 0 }}</strong> 件完成</button>
          <button @click="show('新增事项')">新增 {{ report['新增事项']?.length || 0 }} 件</button>
        </div>
        <div v-if="report['完成事项']?.length" class="plot">
          <span>{{ trend.peak }}</span>
          <svg
            viewBox="0 0 400 106"
            preserveAspectRatio="none"
            role="img"
            :aria-label="'每日完成趋势，最高 ' + trend.peak + ' 件'"
          >
            <path
              d="M8 12H392 M8 55H392 M8 98H392"
              stroke="#e3e9f3"
              stroke-dasharray="4 4"
              fill="none"
            />
            <polygon :points="'8,98 ' + trend.line + ' 392,98'" fill="#edf2fc" />
            <polyline
              :points="trend.line"
              fill="none"
              stroke="#4468bc"
              stroke-width="2"
              vector-effect="non-scaling-stroke"
            />
            <circle
              v-if="trend.points.length === 1"
              cx="200"
              :cy="trend.points[0]?.[1]"
              r="3"
              fill="#4468bc"
            />
          </svg>
          <footer><small>{{ from.slice(5) }}</small><small>{{ end.slice(5) }}</small></footer>
        </div>
        <p v-else class="plot-empty">这段时间还没有完成记录</p>
      </section>
      <section class="insight">
        <header><h3>完成事项构成</h3><small>件</small></header>
        <div class="composition"><div class="stat-ring" :style="{ background: ring }"><strong>{{ report['完成事项']?.length || 0 }}</strong></div>
          <div class="stat-key"><button
            v-for="part in parts"
            :key="part.label"
            @click="detail = { label: part.label, values: report[part.label] || [] }"
          >
            <i :style="{ background: part.color }" />{{ part.label }}<b>{{ part.count }}</b>
          </button></div>
        </div>
      </section>
      <section class="insight">
        <header><h3>完成时段</h3><small>颜色越深，完成越多</small></header>
        <div class="activity-grid">
          <span />
          <small v-for="day in weekdays" :key="day">{{ day }}</small>
          <template v-for="(cells, row) in analysis.activity" :key="row">
            <small>{{ timeBands[row] }}</small>
            <button
              v-for="(items, col) in cells"
              :key="col"
              :disabled="!items.length"
              :aria-label="weekdays[col] + ' ' + timeBands[row] + '，完成 ' + items.length + ' 件'"
              :style="{ background: heatColors[Math.ceil(items.length * 4 / analysis.peak)], color: items.length / analysis.peak > 0.5 ? 'white' : '#334968' }"
              :title="weekdays[col] + ' ' + timeBands[row] + ' · ' + items.length + ' 件'"
              @click="detail = { label: weekdays[col] + ' ' + timeBands[row], values: items }"
            />
          </template>
        </div>
      </section>
      <section class="insight">
        <header><h3>循环清单执行情况</h3><button class="chart-link" @click="show('应有期次')">共 {{ periodCount }} 期 ›</button></header>
        <div
          v-if="periodCount"
          class="period-stack"
          aria-hidden="true"
        >
          <i
            v-for="state in periodStates"
            :key="state.label"
            :style="{ flexGrow: report[state.label]?.length || 0, background: state.color }"
          />
        </div>
        <p v-else class="period-empty">所选期间没有循环期次</p>
        <div class="period-legend stat-key">
          <button
            v-for="state in periodStates"
            :key="state.label"
            @click="detail = { label: state.label, values: report[state.label] || [] }"
          >
            <i :style="{ background: state.color }" />{{ state.label }}<b>{{ report[state.label]?.length || 0 }} 期</b>
          </button>
        </div>
      </section>
    </div>
    <h2 class="workspace-heading">当前安排</h2>
    <div class="report-workspaces">
      <section
        v-for="group in workspaces"
        :key="group.slot"
        class="insight"
      >
        <header><h3>{{ group.title }}</h3></header>
        <slot :name="group.slot" />
        <div class="workspace-links">
          <button
            v-for="label in group.labels.filter(key => report[key]?.length)"
            :key="label"
            @click="show(label)"
          >
            {{ label }} {{ report[label]?.length }} ›
          </button>
        </div>
      </section>
    </div>
    <button
      v-if="report['期间结束计划']?.length"
      class="chart-link"
      @click="show('期间结束计划')"
    >所选期间结束的计划 · {{ report['期间结束计划'].length }} ›</button>
  </section>
  <Modal
    :open="!!detail"
    :title="detail?.label || '明细'"
    @close="detail = null"
  >
    <section
      v-for="day in detail?.dates"
      :key="day"
      class="daily-records"
    >
      <h3>{{ day }} · {{ report[day]?.length }} 件</h3>
      <p v-for="(title, index) in report[day]" :key="index">{{ title }}</p>
    </section>
    <p v-if="!detail?.values.length && !detail?.dates?.length" class="empty">暂无记录</p>
    <p v-for="(title, i) in detail?.values" :key="i">{{ title }}</p></Modal>
</template>
