<script setup lang="ts">
import type { AppClient } from '@t-box/app-sdk'
import type { CalculationHistory, CalculationInput, CalculationResult, CalculatorKind } from '@t-box/calculator-contracts'
import {
  calculatorCatalog,
  getCalculatorDefinition,
  historyLimit,
  historyRecord,
  latestAnswer,
} from '@t-box/calculator-contracts'
import { AppIcon, Modal, SheetSelect, SidePanel } from '@t-box/ui-kit'
import Disclosure from '@t-box/ui-kit/Disclosure.vue'
import { computed, ref, toRaw, watch } from 'vue'
import CalculationForm from './CalculationForm.vue'
import ExpressionCalculator from './ExpressionCalculator.vue'
import { loadHistory, saveHistory } from './history'
import { runtime, saveCalculationShortcut, shortcutState } from './runtime'
import './calculator.css'

const props = defineProps<{
  client: AppClient
  quick?: boolean
  windowState?: Readonly<Record<string, string>>
  kind?: string
  expression?: string
  openRevision?: number
}>()
const kind = ref<CalculatorKind>('scientific')
const revision = ref(0)
const restored = ref<CalculationInput | null>(null)
const pickerOpen = ref(props.windowState?.panel === 'kind')
const historyOpen = ref(props.windowState?.panel === 'history')
const draft = ref<Record<string, string>>({})
const recoveryWarning = ref(false)
const clearOpen = ref(false)
const copied = ref('')
const userId = () => runtime.subject
const records = ref<CalculationHistory[]>(loadHistory(userId()))
const answer = computed(() => latestAnswer(records.value))
const definition = computed(() => getCalculatorDefinition(kind.value))
const options = calculatorCatalog.map((c) => ({
  value: c.id,
  label: c.title,
  description: c.description,
}))
const groups = [...new Set(calculatorCatalog.map((c) => c.group))]
function choose(value: CalculatorKind) {
  kind.value = value
  restored.value = null
  draft.value = {}
  revision.value++
  copied.value = ''
}
watch(
  () => [props.kind, props.expression, props.openRevision],
  () => {
    choose((props.kind ?? 'scientific') as CalculatorKind)
    if (props.expression != null) {
      restored.value = {
        kind: kind.value,
        values: { expression: props.expression, angle: runtime.angle ?? 'deg', ...(runtime.ans && { ans: runtime.ans }) },
      }
    }
  },
  { immediate: true },
)
if (props.windowState) {
  const { panel: _panel, ...values } = props.windowState
  restored.value = { kind: kind.value, values }
}
watch([kind, draft, pickerOpen, historyOpen], () => {
  if (props.quick) {
    return
  }
  const panel = pickerOpen.value ? 'kind' : historyOpen.value ? 'history' : ''
  void props.client.navigation.setRestorePoint({ kind: kind.value }, undefined, { ...draft.value, panel })
    .then(() => {
      recoveryWarning.value = false
    })
    .catch(() => {
      recoveryWarning.value = true
    })
}, { flush: 'post' })
watch(
  () => [runtime.subject, runtime.initialHistory],
  () => {
    records.value = loadHistory(userId())
  },
)
function remember(input: CalculationInput, result: CalculationResult) {
  const record = historyRecord(structuredClone(toRaw(input)), structuredClone(toRaw(result)))
  records.value = [record, ...records.value].slice(0, historyLimit)
  saveHistory(userId(), records.value)
}
const shortcutNotice = ref('')
async function saveShortcut(record: CalculationHistory) {
  try {
    await saveCalculationShortcut(record.input, record.input.values.expression || record.result.title)
    shortcutNotice.value = '已保存，可在系统快捷指令中选择“执行 T方舟 快捷动作”。'
  } catch (cause) {
    shortcutNotice.value = cause instanceof Error ? cause.message : '保存失败'
  }
}
function restore(record: CalculationHistory) {
  try {
    kind.value = getCalculatorDefinition(record.input.kind).id
    restored.value = record.input
    revision.value++
    historyOpen.value = false
  } catch {
    /* An obsolete entry cannot select unregistered code. */
  }
}
function clear() {
  records.value = []
  saveHistory(userId(), [])
  clearOpen.value = false
  historyOpen.value = false
}
async function copy(record: CalculationHistory) {
  try {
    if (!await props.client.clipboard.write(
      record.result.items
        .map((item) => `${item.label}: ${item.value}${item.unit ?? ''}`)
        .join('\n'),
    )) {
      return
    }
    copied.value = record.id
  } catch {
    copied.value = 'failed'
  }
}
</script>

<template>
  <div class="calculator-page" :class="{ 'calculator-page--quick': quick }">
    <small v-if="runtime.historyWarning" role="status">本次计算记录暂未保存在设备上</small>
    <small v-if="recoveryWarning" role="status">当前输入暂时无法在重启后恢复</small>
    <div class="calc-mobile-selector">
      <SheetSelect
        v-model:open="pickerOpen"
        :model-value="kind"
        :options="options"
        label="计算类型"
        @update:model-value="choose"
      /><button
        v-if="records.length"
        class="calc-history-trigger"
        aria-label="计算历史"
        @click="historyOpen = true"
      >
        <AppIcon name="history" :size="20" />
      </button>
    </div>
    <div class="calc-layout">
      <aside class="calc-navigation" aria-label="计算类型">
        <div class="calc-nav-title">
          <span>数学工具</span><button
            v-if="records.length"
            class="calc-history-trigger"
            aria-label="计算历史"
            @click="historyOpen = true"
          >
            <AppIcon name="history" :size="18" />
          </button>
        </div>
        <section v-for="group in groups" :key="group">
          <h2>{{ group }}</h2>
          <button
            v-for="entry in calculatorCatalog.filter((c) => c.group === group)"
            :key="entry.id"
            :aria-current="kind === entry.id ? 'page' : undefined"
            @click="choose(entry.id)"
          >
            {{ entry.title
            }}<AppIcon
              v-if="kind === entry.id"
              name="right"
              :size="14"
            />
          </button>
        </section>
      </aside>
      <section
        class="calc-workbench"
        :class="{
          'calc-expression-mode': kind === 'basic' || kind === 'scientific',
        }"
        :aria-label="definition.title"
      >
        <header class="calc-workbench-heading">
          <h2>{{ definition.title }}</h2>
          <p>{{ definition.description }}</p>
          <span>本地计算 · 离线可用</span>
        </header>
        <ExpressionCalculator
          v-if="kind === 'basic' || kind === 'scientific'"
          :focus-on-open="quick"
          :copy-result="client.clipboard.write"
          :last-answer="answer"
          :scientific="kind === 'scientific'"
          :initial-expression="restored?.values.expression ?? undefined"
          :initial-angle="restored?.values.angle ?? undefined"
          :initial-ans="restored?.values.ans ?? undefined"
          :revision="revision"
          @draft="draft = $event"
          @calculated="remember"
        />
        <CalculationForm
          v-else
          :definition="definition"
          :initial-values="restored?.values"
          :revision="revision"
          @draft="draft = $event"
          @calculated="remember"
        />
        <Disclosure class="calc-notes">
          <template #summary>计算说明</template>
          <p>{{ definition.note }}</p>
        </Disclosure>
      </section>
    </div>
    <SidePanel
      :open="historyOpen"
      title="计算历史"
      @close="historyOpen = false"
    >
      <p class="calc-history-note">仅保留此账号在本机最近 20 次计算。</p>
      <article
        v-for="record in records"
        :key="record.id"
        class="calc-history-item"
      >
        <button
          type="button"
          class="calc-history-restore"
          @click="restore(record)"
        >
          <span class="calc-history-meta">
            <strong>{{ record.result.title }}</strong>
            <time>{{
              new Date(record.time).toLocaleString("zh-CN", {
                month: "numeric",
                day: "numeric",
                hour: "2-digit",
                minute: "2-digit",
              })
            }}</time>
          </span>
          <span v-if="record.input.values.expression" class="calc-history-expression">
            {{ record.input.values.expression }}
          </span>
          <span class="calc-history-answer">{{ record.result.items[0]?.value }}</span>
          <span class="calc-history-edit">重新编辑<AppIcon name="right" :size="12" /></span>
        </button>
        <footer>
          <button v-if="shortcutState.available" @click="saveShortcut(record)">保存为快捷动作</button>
          <button @click="copy(record)">
            {{ copied === record.id ? "已复制" : "复制结果" }}
          </button>
        </footer>
      </article>
      <p
        v-if="copied === 'failed'"
        role="status"
        class="calc-error"
      >
        复制不可用，可选中结果手动复制。
      </p>
      <p v-if="shortcutNotice" role="status">{{ shortcutNotice }}</p>
      <template #footer>
        <button class="calc-clear-history" @click="clearOpen = true">
          清空计算历史
        </button>
      </template>
    </SidePanel>
    <Modal
      :open="clearOpen"
      title="清空计算历史"
      @close="clearOpen = false"
    >
      <p class="calc-history-note">清空此账号在本机的记录，清空后无法恢复。</p>
      <div class="calc-confirm-actions">
        <button class="button button-secondary" @click="clearOpen = false"> 取消</button><button class="button button-primary" @click="clear">清空</button>
      </div>
    </Modal>
  </div>
</template>
