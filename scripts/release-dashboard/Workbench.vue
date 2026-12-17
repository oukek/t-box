<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import Modal from '../../packages/ui-kit/src/dialog/components/Modal.vue'
import FormControl from '../../packages/ui-kit/src/FormControl.vue'
import { connect, connected, disconnect, onEvent, request } from './connection.js'
import ReleasePanel from './ReleasePanel.vue'

const tab = ref('development')
const state = ref({ status: 'stopped', lines: [] })
const config = ref({ fields: [] })
const entries = ref([])
const error = ref('')
const pending = ref(false)
const editing = ref('')
const draft = ref({})
const changed = ref({})
const editRevision = ref('')
const saved = ref('')
const terminal = ref()
const follow = ref(true)
const newKey = ref('')
const newValue = ref('')
const groups = computed(() => [...new Set(config.value.fields.map((field) => field.group))])
const editFields = computed(() => config.value.fields.filter((field) => field.group === editing.value))
const labels = { stopped: '未运行', starting: '正在启动', running: '运行中', stopping: '正在停止', failed: '启动或运行失败' }
const active = computed(() => ['starting', 'running', 'stopping'].includes(state.value.status))
function selectTab(value) {
  tab.value = value
}
const subscriptions = [
  onEvent('development', async (result) => {
    if (result.reset) {
      entries.value = []
    }
    const latest = entries.value.at(-1)?.id || 0
    entries.value = [...entries.value, ...result.lines.filter((line) => line.id > latest)].slice(-1500)
    state.value = result
    await nextTick()
    if (follow.value && terminal.value) {
      terminal.value.scrollTop = terminal.value.scrollHeight
    }
  }),
  onEvent('environment', (value) => {
    if (!editing.value) {
      config.value = value
    }
  }),
  onEvent('development-error', (message) => {
    error.value = message
  }),
]
async function command(action) {
  pending.value = true
  error.value = ''
  saved.value = ''
  try {
    await request(`development.${action}`)
  } catch (cause) {
    error.value = cause.message
  } finally {
    pending.value = false
  }
}
async function edit(group) {
  error.value = ''
  try {
    config.value = await request('environment.read')
    editRevision.value = config.value.revision
    draft.value = Object.fromEntries(config.value.fields.map((field) => [field.key, field.value]))
    changed.value = {}
    newKey.value = ''
    newValue.value = ''
    editing.value = group
  } catch (cause) {
    error.value = cause.message
  }
}
async function save() {
  pending.value = true
  error.value = ''
  try {
    const changes = Object.fromEntries(Object.keys(changed.value).map((key) => [key, draft.value[key]]))
    // For a new file, persist the visible non-secret defaults in the edited group as well.
    if (!config.value.exists) {
      for (const field of editFields.value) {
        if (!field.secret && !Object.hasOwn(changes, field.key)) {
          changes[field.key] = draft.value[field.key]
        }
      }
    }
    if (newKey.value.trim()) {
      changes[newKey.value.trim()] = newValue.value
    }
    config.value = await request('environment.save', { revision: editRevision.value, changes })
    editing.value = ''
    draft.value = {}
    changed.value = {}
    newValue.value = ''
    saved.value = '已保存到 api/.env。' + (active.value ? '重启开发环境后生效。' : '下次启动时生效。')
  } catch (cause) {
    error.value = cause.message
  } finally {
    pending.value = false
  }
}
function closeEditor() {
  if (!pending.value) {
    editing.value = ''
    draft.value = {}
    newValue.value = ''
  }
}
onMounted(connect)
onBeforeUnmount(() => {
  subscriptions.forEach((stop) => stop())
  disconnect()
})
</script>

<template>
  <nav class="workbench-tabs" aria-label="项目工作台">
    <button
      :class="{ selected: tab === 'development' }"
      :aria-pressed="tab === 'development'"
      @click="selectTab('development')"
    >本地开发</button>
    <button
      :class="{ selected: tab === 'release' }"
      :aria-pressed="tab === 'release'"
      @click="selectTab('release')"
    >发布计划</button>
    <span role="status">{{ connected ? '已连接 · t-box' : '连接中断，正在重连…' }}</span>
  </nav>
  <section v-show="tab === 'development'" class="development-page">
    <div class="development-toolbar">
      <div><strong class="dev-state" :data-state="state.status"><i />{{ labels[state.status] }}</strong><p>API、主站、管理后台与全部子应用一起启动。</p></div>
      <div class="dev-actions">
        <button
          v-if="!active"
          :disabled="!connected || pending || state.busy"
          @click="command('start')"
        >启动开发环境</button>
        <template v-else><button
          class="secondary"
          :disabled="!connected || pending || state.busy || state.status === 'stopping'"
          @click="command('stop')"
        >停止</button><button :disabled="!connected || pending || state.busy || state.status === 'stopping'" @click="command('restart')">重启</button></template>
      </div>
    </div>
    <p
      v-if="error && !editing"
      class="workbench-error"
      role="alert"
    >{{ error }}</p>
    <p
      v-if="saved"
      class="workbench-notice"
      role="status"
    >{{ saved }}</p>
    <p v-if="state.needsRestart" class="workbench-notice">本地配置已变化，当前进程仍使用启动时的配置，请重启。</p>
    <div class="development-layout">
      <section class="terminal-card">
        <div class="terminal-heading"><div><span class="terminal-dots">● ● ●</span><b>运行日志</b><small>pnpm dev</small></div><button
          class="text"
          :aria-pressed="follow"
          @click="follow = !follow"
        >{{ follow ? '暂停跟随' : '跟随最新' }}</button></div>
        <div
          ref="terminal"
          class="dev-terminal"
          tabindex="0"
          aria-label="开发环境运行日志"
        >
          <p v-if="!entries.length" class="terminal-empty">{{ active ? '正在准备启动，请稍候…' : '启动后，准备、编译和运行日志会显示在这里。' }}</p>
          <div
            v-for="line in entries"
            :key="line.id"
            class="terminal-line"
            :class="line.stream"
          ><time>{{ new Date(line.time).toLocaleTimeString('zh-CN', { hour12: false }) }}</time><span>{{ line.text }}</span></div>
        </div>
        <div class="terminal-foot"><span>保留最近 1,500 行 · 仅查看输出</span><span v-if="state.pid">PID {{ state.pid }}</span></div>
      </section>
      <div class="development-side">
        <section class="workbench-card"><h2>打开本地服务</h2><a
          href="http://127.0.0.1:5173"
          target="_blank"
          rel="noreferrer"
        >主站 <span>5173 ↗</span></a><a
          href="http://127.0.0.1:5175"
          target="_blank"
          rel="noreferrer"
        >管理后台 <span>5175 ↗</span></a><a
          :href="state.apiOrigin ? state.apiOrigin + '/api/v1/health' : 'http://127.0.0.1:6868/api/v1/health'"
          target="_blank"
          rel="noreferrer"
        >API 健康状态 <span>↗</span></a><p>MySQL 需要先启动。首次使用空开发库，请在终端运行 pnpm db:init。</p></section>
        <section class="workbench-card"><div class="config-heading"><h2>API 配置</h2><small>api/.env</small></div><p v-if="!config.exists">尚未保存本地配置。</p><button
          v-for="group in groups"
          :key="group"
          class="config-row"
          @click="edit(group)"
        ><span>{{ group }}<small>{{ config.fields.filter(field => field.group === group && field.hasValue).length }} 项已配置</small></span><span>编辑 ›</span></button><p>配置只保存到当前项目本地，密钥不在页面回显。短信、微信登录与 AI 服务配置仍在管理后台维护。</p></section>
      </div>
    </div>
  </section>
  <Modal
    :open="!!editing"
    :title="`配置 ${editing}`"
    :busy="pending"
    @close="closeEditor"
  >
    <p class="env-hint">保存到 api/.env；未修改的内容会保留。密钥留空且未编辑时保持原值。</p>
    <div
      v-for="field in editFields"
      :key="field.key"
      class="env-field"
    ><label :for="'env-' + field.key">{{ field.key }}<small v-if="field.secret">{{ field.hasValue ? '已设置 · 输入可替换' : '未设置' }}</small></label><div><FormControl
      :id="'env-' + field.key"
      :model-value="draft[field.key]"
      :type="field.secret ? 'password' : 'text'"
      autocomplete="off"
      :placeholder="field.secret && field.hasValue ? '保持已有值' : ''"
      @update:model-value="value => { draft[field.key] = String(value); changed[field.key] = true }"
    /><button
      v-if="field.secret && field.hasValue"
      class="text"
      @click="draft[field.key] = ''; changed[field.key] = true"
    >清空</button></div></div>
    <details class="env-add"><summary>添加其他环境变量</summary><label for="env-new-key">变量名</label><FormControl
      id="env-new-key"
      v-model="newKey"
      placeholder="例如 TASK_WORKER_MODE"
    /><label for="env-new-value">值（默认隐藏）</label><FormControl
      id="env-new-value"
      v-model="newValue"
      type="password"
      autocomplete="off"
    /></details>
    <p
      v-if="error"
      class="workbench-error"
      role="alert"
    >{{ error }}</p>
    <template #footer><button
      class="secondary"
      :disabled="pending"
      @click="closeEditor"
    >取消</button><button :disabled="pending || !connected" @click="save">{{ pending ? '正在保存…' : '保存到本地' }}</button></template>
  </Modal>
  <ReleasePanel :visible="tab === 'release'" />
</template>

<style>
[hidden] {
  display: none !important;
}
.workbench-tabs {
  width: min(1680px, 96%);
  margin: 0 auto;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 16px 0;
  border-bottom: 1px solid var(--rule);
}
.workbench-tabs button {
  background: transparent;
  color: var(--muted);
  padding: 8px 16px;
  border: 1px solid transparent;
  border-radius: 7px;
}
.workbench-tabs button.selected {
  color: #235dbc;
  background: #eaf0fb;
  border-color: #cbdaf3;
}
.workbench-tabs > span {
  margin-left: auto;
  color: var(--muted);
  font-size: 12px;
}
.development-page {
  width: min(1680px, 96%);
  margin: auto;
  padding: 24px 0 48px;
}
.development-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 20px;
}
.development-toolbar p,
.workbench-card p {
  font-size: 12px;
  color: var(--muted);
  margin-top: 8px;
}
.dev-state {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 16px;
}
.dev-state i {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: #96a3b1;
}
.dev-state[data-state='running'] i {
  background: #29966d;
}
.dev-state[data-state='starting'] i {
  background: #c88824;
}
.dev-state[data-state='failed'] i {
  background: #c44848;
}
.dev-actions {
  display: flex;
  gap: 8px;
}
.development-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 310px;
  gap: 20px;
  align-items: start;
}
.terminal-card {
  border: 1px solid #293b51;
  border-radius: 10px;
  overflow: hidden;
  background: #142033;
}
.terminal-heading,
.terminal-foot {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 16px;
  color: #aebed1;
  font-size: 12px;
}
.terminal-heading {
  background: #1c2c42;
  border-bottom: 1px solid #304159;
}
.terminal-heading > div {
  display: flex;
  align-items: center;
  gap: 14px;
}
.terminal-dots {
  color: #7290b1;
  letter-spacing: 2px;
  font-size: 9px;
}
.terminal-heading b {
  color: #e5edf8;
}
.terminal-heading button {
  color: #c5d7ef;
}
.dev-terminal {
  height: clamp(320px, 61vh, 780px);
  overflow: auto;
  padding: 14px 16px;
  color: #d7e3f2;
  font:
    12px/1.7 ui-monospace,
    SFMono-Regular,
    Consolas,
    monospace;
}
.terminal-empty {
  color: #94a8c1;
  padding: 20px 0;
}
.terminal-line {
  display: grid;
  grid-template-columns: 68px minmax(0, 1fr);
  gap: 12px;
}
.terminal-line time {
  color: #7188a4;
  user-select: none;
}
.terminal-line > span {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.terminal-line.stderr > span {
  color: #f0bcb0;
}
.terminal-line.system > span {
  color: #9ccabb;
}
.terminal-foot {
  border-top: 1px solid #293b51;
  font-size: 11px;
}
.development-side {
  display: grid;
  gap: 16px;
}
.workbench-card {
  background: #fff;
  border: 1px solid var(--rule);
  border-radius: 10px;
  padding: 16px;
}
.workbench-card h2 {
  font-size: 14px;
  margin: 0 0 10px;
}
.workbench-card a {
  display: flex;
  justify-content: space-between;
  padding: 9px 0;
  font-size: 13px;
  border-bottom: 1px solid #eef1f6;
}
.workbench-card a span {
  color: var(--muted);
}
.config-heading {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
}
.config-heading small {
  font:
    11px ui-monospace,
    monospace;
  color: var(--muted);
}
.config-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: 10px 0;
  background: transparent;
  color: var(--ink);
  text-align: left;
  border-bottom: 1px solid #eef1f6;
  border-radius: 0;
  font-size: 13px;
}
.config-row small {
  display: block;
  color: var(--muted);
  font-size: 11px;
  font-weight: 400;
}
.config-row > span:last-child {
  font-weight: 400;
  font-size: 12px;
  color: #235dbc;
}
.workbench-error,
.workbench-notice {
  padding: 10px 14px;
  border-radius: 8px;
  margin-bottom: 14px;
  font-size: 13px;
  background: #fff1ee;
  color: #933729;
}
.workbench-notice {
  background: #eaf3ff;
  color: #34587a;
}
.env-hint {
  color: var(--muted);
  font-size: 12px;
  margin-bottom: 18px;
}
.env-field {
  margin: 14px 0;
}
.env-field label {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  font:
    12px/1.5 ui-monospace,
    monospace;
  margin-bottom: 6px;
  overflow-wrap: anywhere;
}
.env-field label small {
  font: 11px/1.5 sans-serif;
  color: var(--muted);
}
.env-field > div {
  display: flex;
  align-items: center;
  gap: 8px;
}
.env-field > div > button {
  flex-shrink: 0;
  white-space: nowrap;
}
.env-field .ark-control {
  width: 100%;
}
.env-add {
  font-size: 12px;
  margin-top: 20px;
}
.env-add label {
  display: block;
  margin: 10px 0 4px;
}
.env-add .ark-control {
  width: 100%;
}
#workbench .dialog-heading {
  background: transparent;
  border: 0;
}
#workbench .dialog-heading .icon-button {
  background: transparent;
  color: var(--muted);
  font-size: 20px;
  padding: 0 8px;
}
@media (max-width: 800px) {
  .development-layout {
    grid-template-columns: 1fr;
  }
  .development-toolbar {
    align-items: flex-start;
    flex-wrap: wrap;
  }
  .development-side {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .workbench-tabs > span {
    font-size: 11px;
  }
}
@media (max-width: 520px) {
  .workbench-tabs {
    flex-wrap: wrap;
  }
  .workbench-tabs > span {
    flex-basis: 100%;
    margin-left: 0;
  }
  .dev-terminal {
    height: 42dvh;
    min-height: 240px;
  }
  .development-side {
    grid-template-columns: 1fr;
  }
  .terminal-heading small {
    display: none;
  }
}
</style>
