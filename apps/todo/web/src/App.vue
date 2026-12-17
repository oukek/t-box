<script setup lang="ts">
import type { AppClient } from '@t-box/app-sdk'
import type { Item, Kind, Step } from '@t-box/todo-contracts'
import {

  localDay,
  newItem,
  occurs,
  period,
  seriesAt,
  shift,
  stepAt,
  stepOccurs,
} from '@t-box/todo-contracts'
import { AppIcon, Modal, SheetSelect } from '@t-box/ui-kit'
import ContentSkeleton from '@t-box/ui-kit/ContentSkeleton.vue'

import DateSheetField from '@t-box/ui-kit/DateSheetField.vue'
import Disclosure from '@t-box/ui-kit/Disclosure.vue'
import FormControl from '@t-box/ui-kit/FormControl.vue'
import ProgressBar from '@t-box/ui-kit/ProgressBar.vue'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Editor from './Editor.vue'
import PlanStepRow from './PlanStepRow.vue'
import Statistics from './Statistics.vue'
import { useItems } from './store'

const props = defineProps<{ client: AppClient }>()
const { rows, ready, busy, error, load, save, remove } = useItems(props.client)
const tabs = ['我的待办', '循环清单', '长期计划', '统计']
const icons = ['task', 'refresh', 'ledger', 'calendar']
const tab = ref(0)
const filter = ref('今天')
const picked = ref('')
const detail = ref('')
const returnTab = ref(0)
const dateView = ref('')
const clock = ref(new Date())
const today = ref(localDay())
const week = computed(() =>
  Array.from({ length: 7 }, (_, i) => shift(today.value, i)),
)
const currentDay = computed(() => picked.value || today.value)
const editing = ref<Item | null>(null)
const baseRevision = ref(0)
const confirmPlan = ref(false)
const byId = computed(
  () => new Map(rows.value.filter((r) => !r.until).map((r) => [r.item.id, r])),
)
const items = computed(() => [...byId.value.values()].map((r) => r.item))
const series = computed(() => items.value.filter((x) => x.kind === 'list'))
const plans = computed(() => items.value.filter((x) => x.kind === 'plan'))
const category = ref('')
const collections = computed(() => tab.value === 1 ? series.value : plans.value)
const categories = computed(() => [...new Set(collections.value.map((item) => item.category || ''))].sort((a, b) => a.localeCompare(b, 'zh')))
const categoryOptions = computed(() => [{ value: '', label: '全部分类' }, ...categories.value.map((name) => ({ value: 'category:' + name, label: name || '未分类' }))])
watch(categoryOptions, (options) => {
  if (!options.some((option) => option.value === category.value)) {
    category.value = ''
  }
})
const groups = computed(() => {
  const items = collections.value.filter((x) => !category.value || 'category:' + (x.category || '') === category.value)
  return [
    { label: tab.value === 1 ? '使用中' : '进行中', items: items.filter((x) => !x.paused && !x.done) },
    { label: '已暂停', items: items.filter((x) => x.paused && !x.done) },
    { label: '已完成', items: items.filter((x) => x.done) },
  ].filter((group) => group.items.length)
})
const removing = ref<{ id: string, title: string, revision: number } | null>(null)
async function confirmRemove() {
  const target = removing.value
  if (target && await remove(target.id, target.revision)) {
    removing.value = null
    if (!categoryOptions.value.some((option) => option.value === category.value)) {
      category.value = ''
    }
  }
}
const selected = computed(() => byId.value.get(detail.value)?.item)
const revision = (x: Item) => byId.value.get(x.id)?.revision ?? 0
const clone = (x: Item): Item => JSON.parse(JSON.stringify(x))
const instant = () => new Date().toISOString()
function go(n: number) {
  category.value = ''
  tab.value = n
  detail.value = ''
  picked.value = ''
  filter.value = '今天'
  window.scrollTo(0, 0)
}
function open(x: Item, date = '') {
  if (!detail.value) {
    returnTab.value = tab.value
  }
  detail.value = x.kind === 'period' ? x.series : x.id
  tab.value = x.kind === 'plan' ? 2 : 1
  dateView.value = date || x.scheduled || today.value
  window.scrollTo(0, 0)
}
function edit(x: Item) {
  error.value = ''
  editing.value = clone(x)
  baseRevision.value = revision(x)
}
function create() {
  const k: Kind = tab.value === 1 ? 'list' : tab.value === 2 ? 'plan' : 'task'
  edit(
    newItem(
      k,
      k === 'task' && filter.value === '未安排'
        ? ''
        : filter.value === '稍后' ? shift(today.value, 1) : picked.value || today.value,
    ),
  )
}
async function submit(x: Item) {
  if (await save(x, baseRevision.value)) {
    editing.value = null
    if (x.kind === 'list') {
      await load()
    }
    if (x.kind === 'list' || x.kind === 'plan') {
      openCollection(x)
    } else if (x.kind === 'task') {
      if (tab.value === 0 && filter.value === '今天' && x.date === currentDay.value && !x.done) {
        return
      }
      go(0)
      filter.value = x.done ? '已完成' : !x.date ? '未安排' : x.date > today.value ? '稍后' : '今天'
    }
  }
}
const history = computed(() =>
  rows.value
    .filter((r) => r.until)
    .sort((a, b) => a.until!.localeCompare(b.until!)),
)
const at = (s: Item, d: string) => seriesAt(s, history.value, d)
const scheduled = (s: Item, d: string) => occurs(at(s, d), d)
const periodAt = (s: Item, d: string) =>
  byId.value.get(s.id + '_' + d)?.item ?? period(at(s, d), d)
function nearest(s: Item, day: string) {
  const upper = day
  for (let i = 0; i <= 1600; i++) {
    const d = shift(upper, -i)
    if (
      d < s.date &&
      !history.value.some((h) => h.item.id === s.id && d >= h.item.date)
    ) {
      return ''
    }
    if (scheduled(s, d)) {
      return d
    }
  }
  return ''
}
const activePeriod = computed(() => {
  const s = selected.value
  if (s?.kind !== 'list') {
    return null
  }
  const day = dateView.value
  if (!day) {
    return null
  }
  if (byId.value.has(s.id + '_' + day) || scheduled(s, day)) {
    return periodAt(s, day)
  }
  return null
})
const detailItem = computed(() =>
  selected.value?.kind === 'plan' ? selected.value : activePeriod.value,
)
interface Line {
  key: string
  item: Item
  stepId?: string
  title: string
  date: string
  done: string
  meta: string
  urgent: boolean
}
function line(x: Item): Line {
  return {
    key: x.id,
    item: x,
    title: x.title,
    date: x.date,
    done: x.done,
    urgent: x.urgent,
    meta:
      x.kind === 'period'
        ? ruleText(byId.value.get(x.series)?.item) + ' · ' + progress(x)
        : x.origin || x.time || (x.due ? '截止 ' + x.due : '待办事项'),
  }
}
function ruleText(x?: Item) {
  const r = x?.rule
  if (!r) {
    return ''
  }
  return (
    '每' +
    (r.interval > 1 ? ' ' + r.interval + ' ' : '') +
    { day: '天', week: '周', month: '月' }[r.unit] +
    (r.unit === 'week'
      ? ' · ' + r.weekdays.map((n) => '周' + '日一二三四五六'[n]).join('、')
      : r.unit === 'month'
        ? r.lastDay
          ? ' · 月末'
          : ' · ' + Number(x!.date.slice(-2)) + ' 日'
        : '')
  )
}
function unfinishedFirst(steps: Step[], day: string) {
  return [...steps].sort((a, b) => Number(!!stepAt(a, day).done) - Number(!!stepAt(b, day).done))
}
function planCounts(plan: Item, day = currentDay.value) {
  const steps = plan.steps.filter((step) => !step.repeat || stepOccurs(plan, step, day))
  return { done: steps.filter((step) => stepAt(step, day).done).length, total: steps.length }
}
function progress(x: Item, day = currentDay.value) {
  if (x.steps.some((s) => s.repeat)) {
    const { done, total } = planCounts(x, day)
    return done + ' / ' + total + ' 项（含本期）'
  }
  return x.steps.length
    ? x.steps.filter((s) => s.done).length + ' / ' + x.steps.length + ' 项'
    : x.done
      ? '已完成'
      : '待处理'
}
const lines = computed(() => {
  const out: Line[] = []
  const periods = new Map<string, Item>()
  for (const x of items.value) {
    if (x.kind === 'task') {
      out.push(line(x))
    }
    if (x.kind === 'plan') {
      for (const s of x.steps) {
        if (s.repeat) {
          const dates = new Set([picked.value || today.value, ...week.value, ...Object.keys(s.completions || {})])
          for (const day of dates) {
            const done = s.completions?.[day] || ''
            if (!done && (x.paused || x.done || !stepOccurs(x, s, day))) {
              continue
            }
            out.push({ key: x.id + s.id + day, item: x, stepId: s.id, title: s.title, date: day, done, urgent: !!s.urgent || x.urgent, meta: x.title + ' · 循环子项' })
          }
          continue
        }
        if (s.done || (!x.done && !x.paused)) {
          out.push({
            key: x.id + s.id,
            item: x,
            stepId: s.id,
            title: s.title,
            date: s.date,
            done: s.done,
            urgent: !!s.urgent || x.urgent,
            meta: s.milestone ? x.title + ' · 里程碑' : x.title,
          })
        }
      }
    }
    if (x.kind === 'period' && (x.done || x.date !== x.scheduled || x.date === currentDay.value)) {
      periods.set(x.id, x)
    }
  }
  for (const s of series.value) {
    if (s.paused) {
      continue
    }
    const current = localDay(new Date(), s.rule!.zone)
    const last = nearest(s, current)
    const dates = new Set([last, picked.value])
    for (let i = 0; i < 7; i++) {
      dates.add(shift(today.value, i))
    }
    const nextStart = current < s.date ? s.date : shift(current, 1)
    for (let i = 0; i <= 1600; i++) {
      const d = shift(nextStart, i)
      if (s.end && d > s.end) {
        break
      }
      if (scheduled(s, d)) {
        dates.add(d)
        break
      }
    }
    for (const d of dates) {
      if (d && scheduled(s, d)) {
        const x = periodAt(s, d)
        periods.set(x.id, x)
      }
    }
  }
  for (const x of periods.values()) {
    if (!x.skipped) {
      out.push(line(x))
    }
  }
  return out.sort(
    (a, b) =>
      Number(b.urgent) - Number(a.urgent) ||
      a.date.localeCompare(b.date) ||
      a.title.localeCompare(b.title, 'zh'),
  )
})
const dayPlans = computed(() => filter.value === '今天'
  ? plans.value.filter((p) => !p.done && !p.paused && p.date && p.date <= currentDay.value && (!p.end || currentDay.value <= p.end))
  : [])
const visible = computed(() =>
  lines.value.filter((l) => {
    if (filter.value === '已完成') {
      return !!l.done
    }
    if (l.done) {
      return false
    }
    if (filter.value === '未安排') {
      return !l.date
    }
    if (filter.value === '稍后') {
      return l.date > currentDay.value
    }
    if (l.item.kind === 'plan' && dayPlans.value.some((p) => p.id === l.item.id)) {
      return false
    }
    if (l.item.kind === 'period') {
      return l.date === currentDay.value
    }
    if (picked.value) {
      return l.date === picked.value || (l.item.kind === 'task' && !l.date && l.item.due === picked.value)
    }
    return (
      (l.date && l.date <= currentDay.value) ||
      (!l.date && l.urgent) ||
      (!!l.item.due && l.item.due <= currentDay.value)
    )
  }),
)
function selectFilter(f: string) {
  filter.value = f
  picked.value = ''
}
async function change(x: Item, fn: (x: Item) => void) {
  const draft = clone(x)
  fn(draft)
  const saved = await save(draft, revision(x))
  if (saved && x.kind === 'list') {
    await load()
  }
  return saved
}
function toggleStep(x: Item, id: string, day = currentDay.value) {
  return change(x, (v) => {
    const s = v.steps.find((s) => s.id === id)!
    if (s.repeat) {
      s.completions ||= {}
      if (s.completions[day]) {
        delete s.completions[day]
      } else if (!x.paused && !x.done && stepOccurs(x, s, day)) {
        s.completions[day] = instant()
      }
      return
    }
    s.done = s.done ? '' : instant()
    if (v.kind === 'period') {
      v.done = v.steps.every((s) => s.done) ? instant() : ''
    } else if (!s.done) {
      v.done = ''
    }
  })
}
function planInstanceSteps(plan: Item, day: string) {
  if (plan.done || plan.paused || (plan.date && day < plan.date) || (plan.end && day > plan.end)) {
    return []
  }
  return plan.steps.filter((step) => stepOccurs(plan, step, day))
}
function planInstanceStatus(plan: Item, day: string) {
  const steps = planInstanceSteps(plan, day)
  if (!steps.length) {
    return ''
  }
  return steps.every((step) => stepAt(step, day).done) ? '本次已完成' : '完成本次'
}
function finishPlanInstance(plan: Item, day: string) {
  return change(plan, (draft) => {
    const time = instant()
    for (const step of planInstanceSteps(draft, day)) {
      if (stepAt(step, day).done) {
        continue
      }
      if (step.repeat) {
        step.completions ||= {}
        step.completions[day] = time
      } else {
        step.done = time
      }
    }
  })
}
const collectionPeriods = computed(() => {
  const result = new Map<string, Item[]>()
  if (tab.value !== 1 || selected.value) {
    return result
  }
  for (const entry of lines.value) {
    const x = entry.item
    if (x.kind !== 'period') {
      continue
    }
    const parent = byId.value.get(x.series)?.item
    if (!parent?.rule || parent.paused || x.date !== localDay(new Date(clock.value), parent.rule.zone)) {
      continue
    }
    const group = result.get(x.series) || []
    group.push(x)
    result.set(x.series, group)
  }
  return result
})
function toggle(x: Item) {
  return change(x, (v) => {
    v.done = v.done ? '' : instant()
    if (v.kind === 'period') {
      for (const s of v.steps) {
        s.done = v.done
      }
    }
  })
}
function showLine(l: Line) {
  if (l.item.kind === 'task') {
    edit(l.item)
  } else {
    open(l.item, l.item.scheduled || l.date)
  }
}
async function carryStep(p: Item, id: string) {
  const source = p.steps.find((s) => s.id === id)
  if (!source) {
    return
  }
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(p.id + id),
  )
  const hex = Array.from(new Uint8Array(digest))
    .map((n) => n.toString(16).padStart(2, '0'))
    .join('')
  const task = newItem('task', today.value)
  task.id = [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join('-')
  const existing = byId.value.get(task.id)
  if (existing) {
    edit(existing.item)
    return
  }
  task.title = source.title
  task.origin = p.title + ' · ' + p.scheduled
  if (await save(task, 0)) {
    edit(task)
  }
}
function openCollection(s: Item) {
  open(
    s,
    s.kind === 'list'
      ? nearest(s, localDay(new Date(), s.rule!.zone)) || s.date
      : '',
  )
}
async function closePlan() {
  if (selected.value) {
    if (await toggle(selected.value)) {
      confirmPlan.value = false
    }
  }
}
const metrics = computed(() => {
  const open = lines.value.filter(
    (l) => !l.done && !(l.item.kind === 'period' && l.date > today.value),
  )
  return [
    { name: '待处理', list: open },
    { name: '紧急待办', list: open.filter((l) => l.urgent) },
    { name: '已完成', list: lines.value.filter((l) => l.done) },
  ]
})
const metricIndex = ref(-1)
const stageProgress = computed(() => {
  const map = new Map<string, { done: number, total: number }>()
  for (const s of selected.value?.steps ?? []) {
    if (!s.stage) {
      continue
    }
    const count = map.get(s.stage) ?? { done: 0, total: 0 }
    count.total++
    if (stepAt(s, dateView.value).done) {
      count.done++
    }
    map.set(s.stage, count)
  }
  return [...map.entries()]
})
const historyDays = computed(() => {
  const s = selected.value
  if (!s || s.kind !== 'list') {
    return []
  }
  const dates = new Set(
    items.value.filter((x) => x.series === s.id).map((x) => x.scheduled),
  )
  for (let i = 0; i < 90; i++) {
    const d = shift(today.value, -i)
    if (scheduled(s, d)) {
      dates.add(d)
    }
  }
  return [...dates].sort().reverse()
})
const dismissed = ref<string[]>([])
const reminders = computed(() =>
  lines.value.filter((l) => {
    const x = l.item
    if (l.done || !x.reminder || dismissed.value.includes(l.key) || l.stepId) {
      return false
    }
    const zone =
      x.kind === 'period'
        ? byId.value.get(x.series)?.item.rule?.zone
        : undefined
    const date = localDay(clock.value, zone)
    const time = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(clock.value)
    return x.date === date && (!x.time || time >= x.time)
  }),
)
function refresh() {
  clock.value = new Date()
  const d = localDay()
  today.value = d
  if (!document.hidden && !editing.value && !confirmPlan.value) {
    void load()
  }
}
let timer: ReturnType<typeof setInterval>
onMounted(() => {
  refresh()
  window.addEventListener('focus', refresh)
  document.addEventListener('visibilitychange', refresh)
  timer = setInterval(refresh, 60000)
})
onBeforeUnmount(() => {
  clearInterval(timer)
  window.removeEventListener('focus', refresh)
  document.removeEventListener('visibilitychange', refresh)
})
</script>

<template>
  <header class="shell">
    <div class="brand">
      <button
        class="host"
        aria-label="返回桌面"
        title="返回桌面"
        @click="client.navigation.back()"
      ><AppIcon name="left" :size="17" /></button>
      待办事项
    </div>
    <nav aria-label="主导航">
      <button
        v-for="(t, i) in tabs"
        :key="t"
        :class="{ active: tab === i }"
        :aria-current="tab === i ? 'page' : undefined"
        @click="go(i)"
      >
        <AppIcon :name="icons[i]" />{{ t }}
      </button>
    </nav>
  </header>
  <main>
    <div
      v-if="error && !editing"
      class="notice"
      role="alert"
    >
      {{ error }} <button @click="load">重新读取</button>
    </div>
    <div
      v-for="r in reminders"
      :key="r.key"
      class="remind"
      role="status"
    >
      <button @click="showLine(r)">到时提醒 · {{ r.title }}</button><button @click="dismissed.push(r.key)">收起</button>
    </div>
    <ContentSkeleton v-if="!ready && busy" label="正在读取待办" />
    <p v-else-if="!ready">请连接方舟后读取待办</p>
    <template v-else>
      <template v-if="!selected">
        <div class="heading">
          <div>
            <h1>{{ tabs[tab] }}</h1>
            <p>
              {{
                tab === 0
                  ? currentDay
                  : tab === 1
                    ? "共 " + series.length + " 份清单"
                    : tab === 2
                      ? "共 " + plans.length + " 个计划"
                      : "当前事项与未来七天"
              }}
            </p>
          </div>
          <button
            v-if="tab !== 3"
            class="primary"
            @click="create"
          >
            ＋ 新建
          </button>
        </div>
        <template v-if="tab === 0"><div class="switcher">
                                     <button
                                       v-for="f in ['今天', '稍后', '未安排', '已完成']"
                                       :key="f"
                                       :class="{ active: filter === f }"
                                       @click="selectFilter(f)"
                                     >
                                       {{ f === "今天" ? "按日" : f }}
                                     </button>
                                   </div>
          <div v-if="filter === '今天'" class="tools day-picker">
            <button
              v-for="(name, i) in ['今天', '明天', '后天']"
              :key="name"
              class="plain"
              :aria-pressed="currentDay === shift(today, i)"
              @click="picked = i ? shift(today, i) : ''"
            >{{ name }}</button>
            <DateSheetField
              :model-value="currentDay"
              label="选择日期"
              compact
              @update:model-value="picked = $event === today ? '' : $event"
            />
          </div>
          <div class="section-head">
            <h2>{{ filter === "今天" ? "待处理" : filter }}</h2>
            <small>{{ visible.length }} 件</small>
          </div>
          <div
            v-for="l in visible"
            :key="l.key"
            class="row"
          >
            <button
              class="check"
              :class="{ done: l.done }"
              :disabled="busy"
              :aria-label="l.done ? '撤销完成' : l.item.kind === 'period' ? '完成本次清单' : '完成事项'"
              @click="l.stepId ? toggleStep(l.item, l.stepId, l.date) : toggle(l.item)"
            >
              {{ l.done ? "✓" : "" }}</button><button class="text" @click="showLine(l)">
              <strong>{{ l.title }}</strong><small>{{ l.date && l.date !== today ? l.date + " · " : ""
              }}{{ l.meta }}</small></button><span v-if="l.urgent" class="urgent">紧急</span>
          </div>
          <section v-if="dayPlans.length" class="day-plans">
            <h2>进行中的计划</h2>
            <Disclosure
              v-for="plan in dayPlans"
              :key="plan.id"
              class="day-plan"
            >
              <template #summary><strong>{{ plan.title }}</strong><span>{{ progress(plan) }}</span><button
                v-if="planInstanceStatus(plan, currentDay)"
                class="instance-action"
                :disabled="busy || planInstanceStatus(plan, currentDay) === '本次已完成'"
                @click.stop.prevent="finishPlanInstance(plan, currentDay)"
              >{{ planInstanceStatus(plan, currentDay) }}</button><AppIcon name="down" :size="15" /></template>
              <PlanStepRow
                v-for="step in unfinishedFirst(plan.steps.filter(s => s.repeat ? stepOccurs(plan, s, currentDay) : !s.date || s.date === currentDay || (!picked && !s.done && s.date < today)), currentDay)"
                :key="step.id"
                :step="stepAt(step, currentDay)"
                :disabled="busy"
                @toggle="toggleStep(plan, step.id)"
              />
              <button class="plain" @click="open(plan, currentDay)">查看计划</button>
            </Disclosure>
          </section>
          <p v-if="!visible.length && !dayPlans.length" class="empty">
            {{ filter === "今天" ? "这一天没有安排" : "这里暂时没有事项" }}
          </p></template>
        <template v-else-if="tab < 3">
          <SheetSelect
            v-if="collections.length"
            v-model="category"
            label="筛选分类"
            :options="categoryOptions"
            desktop-modal
          />
          <section
            v-for="group in groups"
            :key="group.label"
            class="collection-group"
          >
            <h2>{{ group.label }} <small>{{ group.items.length }}</small></h2>
            <div
              v-for="x in group.items"
              :key="x.id"
              class="item-link"
            >
              <button class="collection-open" @click="openCollection(x)">
                <span class="item-icon"><AppIcon :name="icons[tab]" /></span><span class="item-text"><strong>{{ x.title }}</strong><small>{{ x.category ? x.category + " · " : "" }}{{
                  x.paused
                    ? "已暂停"
                    : x.done
                      ? "已完成"
                      : x.kind === "list"
                        ? ruleText(x)
                        : [x.date, x.end].filter(Boolean).join(" — ")
                          || "未安排日期"
                }}</small></span><small>{{
                  x.kind === "plan" ? progress(x) : x.steps.length + " 个检查项"
                }}</small>
                <AppIcon name="right" :size="15" />
              </button>
              <button
                v-if="x.kind === 'plan' && planInstanceStatus(x, today)"
                class="instance-action"
                :disabled="busy || planInstanceStatus(x, today) === '本次已完成'"
                @click="finishPlanInstance(x, today)"
              >{{ planInstanceStatus(x, today) }}</button>
              <button
                v-for="occurrence in collectionPeriods.get(x.id)"
                :key="occurrence.id"
                class="instance-action"
                :disabled="busy"
                @click="toggle(occurrence)"
              >{{ occurrence.done ? '撤销完成' : '完成本次' }}{{ (collectionPeriods.get(x.id)?.length || 0) > 1 ? ' · ' + occurrence.scheduled : '' }}</button>
              <button
                v-if="x.kind === 'list'"
                class="remove-list"
                :disabled="busy"
                :aria-label="'移除' + x.title"
                @click="removing = { id: x.id, title: x.title, revision: revision(x) }"
              >移除</button>
            </div></section>
          <p v-if="!(tab === 1 ? series : plans).length" class="empty">
            还没有{{ tab === 1 ? "循环清单" : "长期计划" }}，点「新建」添加。
          </p></template>
        <template v-else><div class="numbers">
                           <button
                             v-for="(m, i) in metrics"
                             :key="m.name"
                             class="metric"
                             @click="metricIndex = i"
                           >
                             {{ m.name }}<b>{{ m.list.length }}</b>
                           </button>
                         </div>
          <Statistics :records="rows" :today="today">
            <template #schedule>
              <div class="chart">
                <button
                  v-for="d in week"
                  :key="d"
                  @click="
                    go(0);
                    picked = d;
                  "
                >
                  <b>{{
                    lines.filter((l) => !l.done && l.date === d).length
                  }}</b><i
                    :style="{
                      height:
                        Math.min(
                          85,
                          3
                            + lines.filter((l) => !l.done && l.date === d)
                              .length
                            * 10,
                        ) + 'px',
                    }"
                  /><small>{{ d.slice(-5) }}</small>
                </button>
              </div>
            </template>
            <template #plans>
              <button
                v-for="x in plans"
                :key="x.id"
                class="side-link"
                @click="open(x)"
              >
                <span class="plan-meter"><span>{{ x.title }}</span><ProgressBar :max="planCounts(x).total || 1" :value="planCounts(x).done" /></span><small>{{ progress(x) }}</small>
              </button>
              <p v-if="!plans.length" class="empty">暂无计划</p>
            </template>
            <template #lists>
              <button
                v-for="x in series"
                :key="x.id"
                class="side-link"
                @click="openCollection(x)"
              >
                {{ x.title }}<small>{{ x.paused ? "已暂停" : ruleText(x) }}</small>
              </button>
              <p v-if="!series.length" class="empty">暂无循环清单</p>
            </template>
          </Statistics>
        </template>
      </template>
      <template v-else>
        <div class="heading">
          <div>
            <div class="detail-title">
              <button
                class="back"
                :aria-label="'返回' + tabs[returnTab]"
                :title="'返回' + tabs[returnTab]"
                @click="tab = returnTab; detail = ''"
              >
                <AppIcon name="left" :size="20" />
              </button>
              <h1>{{ selected.title }}</h1>
            </div>
            <p>
              {{
                selected.kind === "list"
                  ? ruleText(selected)
                  : [selected.date, selected.end].filter(Boolean).join(" — ")
              }}
            </p>
          </div>
          <button class="plain" @click="edit(selected)">编辑</button>
        </div>
        <div v-if="selected.kind === 'list'" class="tools">
          <label>查看期次 <DateSheetField v-model="dateView" label="查看期次" /></label><button
            class="plain"
            :disabled="busy"
            @click="
              change(selected, (v) => {
                v.paused = !v.paused;
              })
            "
          >
            {{ selected.paused ? "恢复循环" : "暂停循环" }}
          </button>
        </div>
        <DateSheetField
          v-if="selected.kind === 'plan' && selected.steps.some(s => s.repeat)"
          v-model="dateView"
          label="查看子项日期"
        />
        <div v-if="selected.kind === 'plan' && stageProgress.length" class="stages"><small v-for="[name, count] in stageProgress" :key="name">{{ name }} · {{ count.done }} / {{ count.total }}</small></div>
        <template v-if="detailItem"><div class="section-head">
                                      <h2>{{ selected.kind === "list" ? "本期清单" : "子事项" }}</h2>
                                      <small>{{
                                        detailItem.skipped ? "已跳过" : progress(detailItem, dateView)
                                      }}</small>
                                    </div>
          <div v-if="detailItem.kind === 'plan'">
            <PlanStepRow
              v-for="step in unfinishedFirst(detailItem.steps, dateView)"
              :key="step.id"
              :step="step.repeat && stepOccurs(detailItem, step, dateView) ? stepAt(step, dateView) : step"
              :disabled="busy || !!(step.repeat && (detailItem.done || detailItem.paused || !stepOccurs(detailItem, step, dateView)))"
              @toggle="toggleStep(detailItem, step.id, dateView)"
            />
          </div>
          <div v-else class="sublist">
            <div
              v-for="s in detailItem.steps"
              :key="s.id"
              class="step-row"
            >
              <label :class="{ finished: s.done }"><FormControl
                type="checkbox"
                :checked="!!s.done"
                :disabled="busy || detailItem.skipped"
                @change="toggleStep(detailItem, s.id)"
              />{{ s.title }} <small>{{ [s.milestone ? '里程碑' : '', s.stage, s.date].filter(Boolean).join(' · ') }}</small><span v-if="s.urgent" class="urgent">紧急</span></label><button
                v-if="detailItem.kind === 'period' && !s.done"
                :disabled="busy"
                @click="carryStep(detailItem, s.id)"
              >
                转待办
              </button>
            </div>
          </div>
          <div class="tools">
            <button
              v-if="selected.kind === 'plan' && !selected.done"
              class="plain"
              :disabled="busy"
              @click="
                change(selected, (v) => {
                  v.paused = !v.paused;
                })
              "
            >
              {{ selected.paused ? "恢复计划" : "暂停计划" }}</button><button
              v-if="selected.kind === 'plan'"
              class="plain"
              :disabled="busy"
              @click="
                !selected.done && selected.steps.some((s) => !s.done)
                  ? (confirmPlan = true)
                  : toggle(selected)
              "
            >
              {{ selected.done ? "重新打开计划" : "完成计划" }}</button><template v-else><button
              v-if="!detailItem.steps.length && !detailItem.skipped"
              class="plain"
              :disabled="busy"
              @click="toggle(detailItem)"
            >
              {{ detailItem.done ? "撤销完成" : "完成本次" }}</button><button
              v-if="!detailItem.done"
              class="plain"
              :disabled="busy"
              @click="
                change(detailItem, (v) => {
                  v.skipped = !v.skipped;
                })
              "
            >
              {{ detailItem.skipped ? "恢复本次" : "跳过本次" }}</button><button class="plain" @click="edit(detailItem)">
              调整本次安排
            </button></template>
          </div></template>
        <p v-else class="empty">
          {{ selected.paused ? "循环已暂停" : "所选日期没有安排" }}
        </p>
        <Disclosure v-if="selected.kind === 'list'">
          <template #summary>历史期次</template>
          <button
            v-for="d in historyDays"
            :key="d"
            class="side-link"
            @click="dateView = d"
          >
            {{ d
            }}<small>{{
              periodAt(selected, d).skipped
                ? "已跳过"
                : progress(periodAt(selected, d))
            }}</small>
          </button>
        </Disclosure>
      </template></template>
  </main>
  <Editor
    v-if="editing"
    :value="editing"
    :busy="busy"
    :error="error"
    @close="
      editing = null;
      load();
    "
    @save="submit"
  />
  <Modal
    :open="!!removing"
    title="移除循环清单？"
    :busy="busy"
    @close="removing = null"
  >
    <p>「{{ removing?.title }}」及其历史期次、打勾记录将一并删除。只想停止以后的安排，可以暂停清单。</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <template #footer><button :disabled="busy" @click="removing = null">取消</button><button
      class="primary"
      :disabled="busy"
      @click="confirmRemove"
    >确认移除</button></template>
  </Modal>
  <Modal
    :open="confirmPlan"
    title="完成计划？"
    @close="confirmPlan = false"
  ><p>
     还有
     {{
       selected?.steps.filter((s) => !s.done).length
     }}
     项未做，结束后保留这些记录。
   </p>
    <template #footer><button @click="confirmPlan = false">取消</button><button
      class="primary"
      :disabled="busy"
      @click="closePlan"
    >
      结束计划
    </button></template></Modal>
  <Modal
    :open="metricIndex >= 0"
    :title="metrics[metricIndex]?.name || '明细'"
    @close="metricIndex = -1"
  ><button
     v-for="l in metrics[metricIndex]?.list"
     :key="l.key"
     class="side-link"
     @click="
       metricIndex = -1;
       showLine(l);
     "
   >
     {{ l.title }}<small>{{ l.meta }}</small>
   </button>
    <p v-if="!metrics[metricIndex]?.list.length">暂无事项</p></Modal>
</template>
