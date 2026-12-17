<script setup lang="ts">
import { SheetSelect } from '@t-box/ui-kit'
import { computed, onScopeDispose, ref, watch } from 'vue'
import { exportWorkspaceFile } from '../app-runtime/workspaceRoutes'
import { getApplication } from '../applications'
import { identity } from '../session'
import { diagnostics } from './index'
import { labels } from './journal'

const props = defineProps<{ initialApp?: string }>()
const app = ref(props.initialApp ?? '')
const instance = ref('')
const appName = (id: string) => getApplication(id)?.name ?? id
const apps = computed(() => {
  const ids = new Set(diagnostics.rows.value.map((row) => row.appId))
  if (app.value) {
    ids.add(app.value)
  }
  return [{ label: '全部应用', value: '' }, ...[...ids].map((value) => ({ value, label: appName(value) }))]
})
const byApp = computed(() => diagnostics.rows.value.filter((row) => !app.value || row.appId === app.value))
const instanceName = (id: number) => id ? '实例 ' + id : '资源维护'
const instances = computed(() => {
  const ids = new Set(byApp.value.map((row) => row.instance))
  return [{ label: '全部实例', value: '' }, ...[...ids].map((id) => ({ value: String(id), label: instanceName(id) }))]
})
const rows = computed(() => byApp.value.filter((row) => !instance.value || instance.value === String(row.instance)))
const stages = { resolving: '读取启动信息', resources: '准备资源', preparing: '准备资源', queued: '等待运行容器', loading: '加载页面', connecting: '连接应用', rollback: '回滚版本' }
const notice = ref('')
const saving = ref(false)
let lifetime = new AbortController()
watch(app, () => {
  instance.value = ''
})
watch([app, instance], () => {
  notice.value = ''
})
watch([() => identity.user?.id, () => identity.token], () => {
  lifetime.abort()
  lifetime = new AbortController()
  saving.value = false
  app.value = instance.value = notice.value = ''
}, { flush: 'sync' })
onScopeDispose(() => lifetime.abort())

async function save() {
  const { signal } = lifetime
  saving.value = true
  notice.value = ''
  try {
    const data = JSON.stringify({ version: 1, events: rows.value }, null, 2)
    const file = new File([data], 'ark-diagnostics.json', { type: 'application/json' })
    const saved = await exportWorkspaceFile(file, 'save', signal, () => signal.throwIfAborted())
    if (!signal.aborted) {
      notice.value = saved ? '已导出所选记录' : '已取消导出'
    }
  } catch (error) {
    if (!signal.aborted) {
      notice.value = error instanceof Error && error.name === 'AbortError' ? '已取消导出' : '导出失败，请检查文件保存权限。'
    }
  } finally {
    if (!signal.aborted) {
      saving.value = false
    }
  }
}
</script>

<template>
  <section class="diagnostic">
    <div class="filters">
      <SheetSelect
        v-model="app"
        :options="apps"
        label="筛选应用"
      />
      <SheetSelect
        v-model="instance"
        :options="instances"
        label="筛选实例"
      />
    </div>
    <p>仅保留本次会话最近 200 条记录，换账号或重载后清空。</p>
    <div class="actions">
      <strong>{{ rows.length }} 条记录</strong>
      <button
        class="button button-secondary"
        :disabled="!rows.length || saving"
        @click="save"
      >{{ saving ? '正在导出…' : '导出脱敏记录' }}</button>
    </div>
    <p v-if="notice" role="status">{{ notice }}</p>
    <p v-if="!rows.length">暂无匹配记录</p>
    <ol v-else>
      <li v-for="row in rows" :key="row.sequence">
        <time :datetime="row.time">{{ new Date(row.time).toLocaleTimeString('zh-CN', { hour12: false }) }}</time>
        <div>
          <strong :class="{ issue: row.code || ['damaged', 'missing', 'denied', 'failed'].includes(row.kind) }">{{ labels[row.kind] }}</strong>
          <span v-if="row.stage"> · {{ stages[row.stage] }}</span>
          <span v-if="row.duration !== undefined"> · {{ row.duration }} ms</span>
          <small>{{ appName(row.appId) }} · {{ instanceName(row.instance) }}<template v-if="row.attempt"> · 第 {{ row.attempt }} 次启动</template></small>
          <code v-if="row.method || row.code">{{ [row.method, row.code].filter(Boolean).join(' · ') }}</code>
        </div>
      </li>
    </ol>
  </section>
</template>

<style scoped>
.diagnostic {
  font-size: 14px;
  overflow-wrap: anywhere;
}
.filters {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.actions {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.actions .button {
  font-size: 13px;
  padding: 6px 10px;
}
ol {
  margin: 8px 0 0;
  padding: 0;
  list-style: none;
}
li {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 14px;
  padding: 10px 0;
  border-top: 1px solid #dfe7e5;
  line-height: 1.6;
}
small,
code {
  display: block;
}
time,
code {
  font-variant-numeric: tabular-nums;
  font-size: 12px;
}
p,
small,
time,
span {
  color: var(--muted);
  font-size: 12px;
}
strong {
  color: #126a59;
}
.issue {
  color: #aa382c;
}
</style>
