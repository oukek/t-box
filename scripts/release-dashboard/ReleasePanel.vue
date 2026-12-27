<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { createMarkdownRenderer } from '../../app/src/core/markdown'
import Modal from '../../packages/ui-kit/src/dialog/components/Modal.vue'
import { connected, onEvent, request } from './connection.js'
import { drawGraph } from './graph.js'

const props = defineProps({ visible: Boolean })
const renderMarkdown = createMarkdownRenderer(window)
const guide = ref({})
const guideHtml = computed(() => renderMarkdown(guide.value.markdown || ''))
const state = ref()
const error = ref('')
const selected = ref('')
const decision = ref()
const sending = ref(false)
const flow = ref()
const log = ref()
const logSelection = ref()
const logContent = ref()
const manualLog = ref(false)
let disposeGraph
let seenPrompt
const labels = { done: '已完成', running: '执行中', confirm: '待确认', pending: '待执行', failed: '失败', blocked: '等待依赖', paused: '已中断' }
const gitLabels = { success: '成功', skipped: '跳过', failure: '失败', in_progress: '执行中', completed: '结束', queued: '排队中', waiting: '等待中', cancelled: '已取消', timed_out: '超时', pending: '待执行' }
const node = computed(() => state.value?.nodes.find((n) => n.id === selected.value))
const done = computed(() => state.value?.nodes.filter((n) => n.status === 'done').length || 0)
const live = computed(() => state.value?.nodes.find((n) => ['failed', 'running', 'confirm'].includes(n.status)))
const canStart = computed(() => state.value && !state.value.plan.previewOnly && !state.value.complete && !state.value.blocked && !state.value.busy)
const canRetry = computed(() => canStart.value && state.value.resume && state.value.nodes.some((n) => ['failed', 'paused'].includes(n.status)))
const status = computed(() => {
  const s = state.value
  if (s?.plan.previewOnly) {
    return '仅供预览'
  }
  return !s ? '正在读取计划' : s.complete ? '计划已完成' : s.blocked ? '计划已变更' : s.prompt ? '等待你的确认' : s.busy ? '正在执行' : s.failed ? '执行已停止' : s.resume ? '等待继续' : '等待开始'
})
const detail = computed(() => {
  const s = state.value
  if (!s) {
    return ''
  }
  if (s.plan.previewOnly) {
    return '请从下方发布清单指定的独立工作台开始发布。'
  }
  if (s.complete) {
    return s.plan.ios ? s.plan.ios.upload ? 'iOS 已上传，待苹果处理；请在 TestFlight 验证后到 App Store Connect 选择构建并提交审核，尚未上架。' : 'iOS IPA 已生成，可在 Actions 下载；尚未上传 App Store Connect。' : '请重新编写 release-plan.json，准备下一次发布。'
  }
  return s.blocked ? '请恢复正在执行的计划，再继续这一批。' : live.value?.label || ''
})
function confirmPrompt() {
  const s = state.value
  decision.value = { title: s.prompt.message, summary: s.prompt.details || s.plan.notes, method: 'release.answer', params: { id: s.prompt.id, key: s.key, accept: true } }
}
function start(retry = false, revise = false) {
  const s = state.value
  decision.value = { title: revise || s.revise ? '使用当前工作区修订本批次？' : retry ? '重试失败任务？找不到原运行时会另行确认重新派发。' : s.resume ? '继续执行本次计划？' : '开始本次发布？', summary: [s.plan.notes, ...s.nodes.filter((n) => n.status !== 'done').map((n) => '→ ' + n.label)].join('\n'), method: 'release.start', params: { key: s.key, retry, revise } }
}
async function refreshPlan() {
  try {
    await request('release.refresh')
  } catch (cause) {
    error.value = cause.message
  }
}
async function confirm() {
  if (!decision.value || sending.value) {
    return
  }
  sending.value = true
  try {
    await request(decision.value.method, decision.value.params)
  } catch (cause) {
    error.value = cause.message
  } finally {
    sending.value = false
    decision.value = undefined
  }
}
function clearLog() {
  logSelection.value = undefined
  log.value = undefined
  if (connected.value) {
    void request('logs.unsubscribe').catch(() => {})
  }
}
function closeInspector() {
  selected.value = ''
  manualLog.value = false
  clearLog()
}
async function subscribeLog() {
  if (!logSelection.value) {
    return
  }
  try {
    await request('logs.subscribe', logSelection.value)
  } catch (cause) {
    log.value = { state: 'error', message: cause.message }
  }
}
function showLog(job, stepIndex, manual = true) {
  if (manual) {
    manualLog.value = true
  }
  if (logSelection.value?.jobId === job.id && logSelection.value?.stepIndex === stepIndex) {
    if (manual) {
      clearLog()
    }
    return
  }
  const n = node.value
  logSelection.value = { key: state.value.key, nodeId: n.id, jobId: job.id, stepIndex, attempt: n.attempt, subscription: crypto.randomUUID(), title: stepIndex === undefined ? job.name + ' · 完整任务日志' : job.steps[stepIndex].name, link: n.link + '/job/' + job.id + (stepIndex === undefined || !Number.isInteger(job.steps[stepIndex].number) ? '' : '#step:' + job.steps[stepIndex].number + ':1') }
  log.value = { state: 'waiting', message: '正在读取 GitHub 日志…' }
  void subscribeLog()
}
const unsubscribe = [
  onEvent('release-guide', (value) => {
    guide.value = value
  }),
  onEvent('release', (value) => {
    state.value = value
    error.value = ''
    const target = logSelection.value
    const current = value.nodes.find((n) => n.id === target?.nodeId)
    if (target && (target.key !== value.key || target.attempt !== current?.attempt || !current?.jobs?.some((j) => j.id === target.jobId))) {
      clearLog()
    }
    const d = decision.value
    if (d && (d.params.key !== value.key || value.complete || value.blocked || (d.params.id && d.params.id !== value.prompt?.id))) {
      decision.value = undefined
    }
  }),
  onEvent('release-error', (message) => {
    error.value = message
    decision.value = undefined
  }),
  onEvent('release-log', async (value) => {
    if (value.subscription !== logSelection.value?.subscription) {
      return
    }
    const atBottom = !logContent.value || logContent.value.scrollHeight - logContent.value.scrollTop - logContent.value.clientHeight < 40
    log.value = { ...value, text: value.text || log.value?.text }
    await nextTick()
    if (atBottom && logContent.value) {
      logContent.value.scrollTop = logContent.value.scrollHeight
    }
  }),
  onEvent('connected', () => {
    if (logSelection.value) {
      void subscribeLog()
    }
  }),
]
watch([() => state.value?.nodes, () => props.visible], async () => {
  if (!props.visible || !state.value) {
    return
  }
  await nextTick()
  disposeGraph?.()
  flow.value.replaceChildren()
  disposeGraph = drawGraph(flow.value, state.value.nodes, (n) => {
    clearLog()
    manualLog.value = false
    selected.value = n.id
  })
}, { deep: true })
watch([() => state.value?.prompt, () => props.visible], () => {
  const prompt = state.value?.prompt
  if (props.visible && prompt && prompt.id !== seenPrompt && !state.value.blocked) {
    seenPrompt = prompt.id
    confirmPrompt()
  }
})
watch([node, () => props.visible], () => {
  if (!props.visible) {
    clearLog()
    return
  }
  if (manualLog.value || !node.value) {
    return
  }
  for (const job of node.value.jobs || []) {
    const index = job.steps.findIndex((s) => s.status === 'in_progress')
    if (index >= 0) {
      showLog(job, index, false)
      return
    }
  }
  clearLog()
}, { deep: true })
onBeforeUnmount(() => {
  unsubscribe.forEach((stop) => stop())
  disposeGraph?.()
  clearLog()
})
</script>

<template>
  <section v-show="visible" id="release-panel">
    <main>
      <aside>
        <template v-if="state">
          <div class="branch">{{ [state.plan.branch, state.plan.ui && `UI ${state.plan.ui}`, state.plan.ios && `iOS ${state.plan.ios.version} (${state.plan.ios.buildNumber})`, state.sha?.slice(0, 7)].filter(Boolean).join(' / ') }}</div>
          <h1>发布计划</h1><p id="notes">{{ state.plan.notes }}</p>
          <a href="#guide-title">查看发布前准备和验收步骤 ↓</a>
        </template>
        <section class="progress-card">
          <h2 role="status">{{ status }}</h2>
          <progress
            :value="done"
            :max="state?.nodes.length || 1"
            aria-label="发布进度"
          />
          <p v-if="state" id="progress">{{ done }} / {{ state.nodes.length }} 个节点已完成</p>
          <p id="detail">{{ detail }}</p>
          <p
            v-if="error || state?.failed"
            id="error"
            role="alert"
          >{{ error || state.failed }}</p>
          <button
            v-if="error"
            class="secondary"
            :disabled="!connected"
            @click="refreshPlan"
          >重新读取计划</button>
          <button
            v-if="canStart"
            :disabled="!connected || !!error"
            @click="start()"
          >{{ state.revise ? '核对修订计划…' : state.resume ? '继续本次发布' : '开始发布…' }}</button>
          <button
            v-if="canRetry"
            class="secondary"
            :disabled="!connected || !!error"
            @click="start(true)"
          >续跑并重试失败任务</button>
          <button
            v-if="canRetry"
            class="secondary"
            :disabled="!connected || !!error"
            @click="start(false, true)"
          >使用修复后的代码…</button>
          <button
            v-if="state?.prompt && !state.plan.previewOnly && !state.blocked"
            :disabled="!connected || !!error"
            @click="confirmPrompt"
          >查看并确认</button>
        </section>
        <p v-if="state?.completedAt" class="tip">完成于 {{ new Date(state.completedAt).toLocaleString('zh-CN') }}</p>
      </aside>
      <section class="graph">
        <div class="graph-title"><h2>执行流程</h2><button
          v-if="live"
          class="text"
          @click="flow.querySelector('.graph-node:is([data-status=running],[data-status=confirm],[data-status=failed])')?.scrollIntoView({ block: 'center' })"
        >定位当前节点 ↓</button></div>
        <p class="flow-guide"><span class="flow-direction-desktop">从左向右 →（可横向滚动）</span><span class="flow-direction-mobile">从上向下 ↓</span> 箭头指向后续步骤；有多个前置步骤时，全部完成后才能继续。点击节点查看依赖。</p>
        <div class="board"><div id="flow" ref="flow" /></div>
        <section class="operator-guide" aria-labelledby="guide-title">
          <h2 id="guide-title">发布操作手册</h2>
          <p class="tip">来自工作区的《更新与发布清单.md》，保存后实时更新。</p>
          <p v-if="guide.error" role="alert">{{ guide.error }}</p>
          <article v-else v-html="guideHtml" />
        </section>
      </section>
    </main>
    <Modal
      :open="!!node && visible"
      :title="node?.label || '执行详情'"
      class="release-inspector"
      @close="closeInspector"
    >
      <template v-if="node">
        <p class="inspection-status">{{ labels[node.status] }}{{ node.attempt ? ` · 第 ${node.attempt} 次运行` : '' }}</p>
        <p v-if="node.deps.length" class="prereqs">依赖：{{ node.deps.map((id) => state.nodes.find((n) => n.id === id)?.label).join('、') }}</p>
        <p v-if="node.reusedFrom">复用提交 {{ node.reusedFrom.slice(0, 8) }} 的已核验构建</p>
        <p v-if="node.syncError">{{ node.syncError }}</p>
        <p
          v-for="(failure, index) in node.failures"
          :key="index"
          class="failure-note"
        >{{ new Date(failure.at).toLocaleString() }} · {{ failure.reason }}</p>
        <a
          v-if="node.link"
          :href="node.link"
          target="_blank"
          rel="noreferrer"
        >在 GitHub 查看运行日志 ↗</a>
        <section v-for="job in node.jobs" :key="job.id">
          <div class="job-heading"><h3>{{ job.name }} · {{ gitLabels[job.conclusion || job.status] || job.status }}</h3><button
            class="text"
            :disabled="!connected"
            @click="showLog(job)"
          >完整任务日志</button></div>
          <section v-if="logSelection?.jobId === job.id && logSelection.stepIndex === undefined" id="log-panel">
            <div class="job-heading"><h3>{{ logSelection.title }}</h3><button
              class="secondary"
              :disabled="!connected"
              @click="subscribeLog"
            >重新读取</button></div>
            <p id="log-message" role="status">{{ log?.message }}{{ log?.truncated ? ' 仅展示末尾 200,000 个字符，完整内容请到 GitHub 查看。' : '' }}</p>
            <a
              id="log-link"
              :href="logSelection.link"
              target="_blank"
              rel="noreferrer"
            >在 GitHub 查看实时或完整日志 ↗</a>
            <pre
              id="log-content"
              :ref="el => logContent = el"
              tabindex="0"
              aria-label="GitHub Actions 日志"
            >{{ log?.text || '' }}</pre>
          </section>
          <div
            v-for="(step, index) in job.steps"
            :key="index"
            class="job-step"
            :class="step.conclusion || step.status"
          >
            <button
              class="step-heading"
              :disabled="!connected || ['queued', 'pending'].includes(step.status)"
              :aria-expanded="logSelection?.jobId === job.id && logSelection.stepIndex === index"
              @click="showLog(job, index)"
            ><span class="step-chevron">{{ logSelection?.jobId === job.id && logSelection.stepIndex === index ? '⌄' : '›' }}</span><span>{{ step.name }}</span><small>{{ gitLabels[step.conclusion || step.status] || step.status }}</small></button>
            <section v-if="logSelection?.jobId === job.id && logSelection.stepIndex === index" id="log-panel">
              <div class="job-heading"><h3>{{ logSelection.title }}</h3><button
                class="secondary"
                :disabled="!connected"
                @click="subscribeLog"
              >重新读取</button></div>
              <p id="log-message" role="status">{{ log?.message }}{{ log?.truncated ? ' 仅展示末尾 200,000 个字符，完整内容请到 GitHub 查看。' : '' }}</p>
              <a
                id="log-link"
                :href="logSelection.link"
                target="_blank"
                rel="noreferrer"
              >在 GitHub 查看实时或完整日志 ↗</a>
              <pre
                id="log-content"
                :ref="el => logContent = el"
                tabindex="0"
                aria-label="GitHub Actions 日志"
              >{{ log?.text || '' }}</pre>
            </section>
          </div>
        </section>
        <p v-if="!node.jobs?.length && node.id.startsWith('build-')" class="prereqs">GitHub 返回任务后在这里展示各步骤。</p>

      </template>
    </Modal>
    <Modal
      :open="!!decision && visible"
      :title="decision?.title || '确认发布'"
      :busy="sending"
      @close="decision = undefined"
    >
      <pre id="summary">{{ decision?.summary }}</pre>
      <template #footer><button
        class="secondary"
        :disabled="sending"
        @click="decision = undefined"
      >暂缓</button><button :disabled="sending || !connected" @click="confirm">确认</button></template>
    </Modal>
  </section>
</template>

<style>
#workbench .release-inspector {
  width: min(960px, calc(100% - 32px));
}
</style>

<style>
#workbench .job-step {
  display: block;
  padding: 0;
  margin: 6px 0;
  border: 1px solid #dce4df;
  border-radius: 8px;
  overflow: hidden;
}
#workbench .step-heading {
  display: flex;
  width: 100%;
  gap: 10px;
  align-items: center;
  text-align: left;
  background: #f1f5f3;
  color: #243c32;
  border-radius: 0;
  padding: 12px;
}
#workbench .step-heading small {
  margin-left: auto;
  white-space: nowrap;
}
#workbench .step-chevron {
  width: 14px;
  flex-shrink: 0;
}
#workbench .job-step #log-panel {
  margin: 0;
  border: 0;
  padding: 12px;
}
#workbench #log-content {
  max-height: 360px;
  overflow: auto;
  white-space: pre;
}
</style>
