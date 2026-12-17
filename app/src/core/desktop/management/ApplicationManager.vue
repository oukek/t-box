<script setup lang="ts">
import type { AppWindow } from '../windows/windowWorkspace'
import { AppIcon, Modal } from '@t-box/ui-kit'
import { computed, ref, watch } from 'vue'
import { appCatalog } from '../../app-runtime/catalog'
import { databaseUsage } from '../../app-runtime/database/store'
import { deviceStorageUsage } from '../../app-runtime/deviceStorage'
import DiagnosticPanel from '../../diagnostics/DiagnosticPanel.vue'
import DevicePermissionsPage from '../../native-runtime/DevicePermissionsPage.vue'
import { identity } from '../../session'
import { tasks } from '../../tasks/manager'
import DockIcon from '../components/DockIcon.vue'
import { useApplicationInventory } from './inventory'
import { grantSummary } from './permissions'
import ResourcePanel from './ResourcePanel.vue'
import SyncPanel from './SyncPanel.vue'

const props = defineProps<{ windows: AppWindow[], activeKey?: string, initialId?: string }>()
const emit = defineEmits<{ dismiss: [], resume: [item: AppWindow], closeWindow: [item: AppWindow] }>()
const inventory = useApplicationInventory(() => props.windows, () => props.activeKey)
const diagnosing = ref(false)
const selectedId = ref(props.initialId)
const selected = computed(() => inventory.value.find(({ app }) => app.id === selectedId.value))
const usage = ref<ReturnType<typeof deviceStorageUsage>>()
const database = ref<Awaited<ReturnType<typeof databaseUsage>>>()
let usageRevision = 0
const taskLabels = { queued: '排队中', running: '进行中', cancelled: '已取消', failed: '失败', completed: '已完成' }
function refreshUsage() {
  const revision = ++usageRevision
  const id = selected.value?.app.id
  const userId = identity.user?.id
  usage.value = id ? deviceStorageUsage(id, userId) : undefined
  database.value = undefined
  if (id) {
    void databaseUsage(id, userId).then((result) => {
      if (revision === usageRevision) {
        database.value = result
      }
    }).catch(() => {})
  }
}
watch([() => selected.value?.app.id, () => identity.user?.id], ([id]) => {
  if (!id) {
    selectedId.value = undefined
  }
  refreshUsage()
}, { immediate: true })
function resume(item: AppWindow) {
  emit('dismiss')
  emit('resume', item)
}
function size(bytes: number) {
  if (bytes < 1024) {
    return bytes + ' B'
  }
  return bytes < 1048576 ? (bytes / 1024).toFixed(1) + ' KB' : (bytes / 1048576).toFixed(1) + ' MB'
}
</script>

<template>
  <Modal
    open
    :title="diagnosing ? '系统诊断中心' : selected?.app.name || '应用管理中心'"
    @close="emit('dismiss')"
  >
    <DiagnosticPanel v-if="diagnosing" :initial-app="selected?.app.id" />
    <div v-else-if="!selected" class="inventory">
      <p class="hint">{{ inventory.length }} 个应用 · {{ windows.length }} 个运行窗口</p>
      <p v-if="!inventory.length" class="hint">{{ appCatalog.loading ? '正在读取应用…' : '暂无可管理的应用' }}</p>
      <button
        v-for="row in inventory"
        :key="row.app.id"
        class="entry"
        @click="selectedId = row.app.id"
      >
        <DockIcon :app="row.app" :status="row.status" />
        <strong>{{ row.app.name }}</strong>
        <small :class="{ running: row.windows.length }">
          {{ row.windows.length ? row.windows.length + ' 个窗口' : '未运行' }}
          <template v-if="row.jobs.length"> · {{ row.jobs.length }} 项任务</template>
        </small>
        <AppIcon name="right" :size="16" />
      </button>
    </div>
    <div
      v-else
      :key="selected.app.id"
      class="details"
    >
      <h3>运行窗口 · {{ selected.windows.length }}</h3>
      <p v-if="!selected.windows.length" class="hint">当前没有运行窗口</p>
      <div
        v-for="{ item, title, version, state } in selected.windows"
        :key="item.id"
        class="instance"
      >
        <div class="line">
          <button
            class="resume"
            :aria-label="'切换到' + title"
            @click="resume(item)"
          >
            <strong>{{ title }}</strong>
            <small>{{ state }} · {{ version ? '运行版本 ' + version : '运行版本未知' }}</small>
          </button>
          <button
            class="button button-secondary"
            :aria-label="'关闭窗口 ' + title"
            :disabled="item.closing"
            @click="emit('closeWindow', item)"
          >{{ item.closing ? '检查中…' : '关闭窗口' }}</button>
        </div>
        <p v-if="item.closeError" role="alert">{{ item.closeError }}</p>
      </div>
      <h3>后台任务 · {{ selected.jobs.length }}</h3>
      <p v-if="!selected.jobs.length" class="hint">暂无任务</p>
      <div
        v-for="job in selected.jobs"
        :key="job.id"
        class="line"
      >
        <div>
          <strong>{{ job.title }}</strong>
          <small>{{ taskLabels[job.status] }}{{ job.stage && job.stage !== taskLabels[job.status] ? ' · ' + job.stage : '' }}{{ job.status === 'running' && job.progress !== undefined ? ' ' + job.progress + '%' : '' }}</small>
        </div>
        <button
          v-if="job.status === 'running' || job.status === 'queued'"
          class="button button-secondary"
          @click="tasks.cancel(job)"
        >取消任务</button>
        <button
          v-if="job.status === 'failed' && job.run"
          class="button button-secondary"
          @click="tasks.retry(job)"
        >重试</button>
      </div>
      <p v-if="selected.jobs.length" class="hint">关闭窗口后任务会继续，可在任务中心查看结果。</p>
      <h3>本机存储</h3>
      <div class="line">
        <span v-if="usage">{{ size(usage.bytes) }} · {{ usage.records }} 条记录 · {{ usage.drafts }} 份草稿</span>
        <span v-else>暂时无法读取</span>
        <button
          class="icon-button"
          aria-label="刷新存储用量"
          @click="refreshUsage"
        ><AppIcon name="refresh" :size="16" /></button>
      </div>
      <p v-if="database?.count" class="hint">另有 {{ database.count }} 个本地数据库，占用 {{ size(database.bytes) }}</p>
      <p class="hint">仅统计当前账号的本地数据，不含应用包、附件和云端数据。</p>
      <SyncPanel :key="selected.app.id" :app-id="selected.app.id" />
      <h3>离线资源</h3>
      <ResourcePanel
        :app-id="selected.app.id"
        :running="!!selected.windows.length"
        :format-size="size"
      />
      <h3>应用权限</h3>
      <p v-if="selected.grants" class="hint">
        {{ appCatalog.stale ? '上次同步的安装授权' : '安装授权' }} · {{ grantSummary(selected.app.id, selected.grants) || '无' }}
      </p>
      <DevicePermissionsPage class="grants" :app-id="selected.app.id" />
    </div>
    <template #footer>
      <button
        v-if="diagnosing"
        class="button button-secondary"
        @click="diagnosing = false"
      ><AppIcon name="left" :size="15" />返回应用管理</button>
      <button
        v-else
        class="button button-secondary"
        @click="diagnosing = true"
      >系统诊断中心</button>
      <button
        v-if="selected && !diagnosing"
        class="button button-secondary"
        @click="selectedId = undefined"
      ><AppIcon name="left" :size="15" />全部应用</button>
    </template>
  </Modal>
</template>

<style scoped>
.inventory,
.details {
  font-size: 14px;
}
.entry,
.line {
  display: flex;
  align-items: center;
  gap: 12px;
}
.entry,
.resume {
  background: transparent;
  border: 0;
  text-align: left;
  color: inherit;
  font: inherit;
  cursor: pointer;
  overflow-wrap: anywhere;
  border-radius: 8px;
}
.entry {
  padding: 10px 8px;
  width: 100%;
  --dock-icon-size: 34px;
}
.entry:hover,
.resume:hover {
  background: #edf6f2;
}
.entry strong,
.resume,
.line > div {
  flex: 1;
  min-width: 0;
}
.resume {
  display: grid;
  gap: 4px;
  padding: 6px;
  margin-left: -6px;
}
.resume:hover strong,
.running {
  color: #126a59;
}
small,
.hint {
  color: var(--muted);
  font-size: 12px;
  line-height: 1.6;
}
small {
  display: block;
}
.hint {
  margin: 4px 0 8px;
}
.line {
  justify-content: space-between;
  padding: 4px 0;
}
.line .button {
  flex: none;
  font-size: 13px;
  padding: 6px 10px;
}
h3 {
  font-size: 14px;
  margin: 16px 0 6px;
  padding-top: 14px;
  border-top: 1px solid #dfe7e5;
}
h3:first-child {
  padding: 0;
  border: 0;
  margin: 0;
}
.grants.device-permissions-page {
  padding: 0;
}
[role='alert'] {
  color: #aa382c;
  font-size: 13px;
  margin: 4px 0;
}
@media (max-width: 480px) {
  .entry,
  .line {
    gap: 7px;
  }
  .entry {
    padding-inline: 2px;
  }
  .entry small {
    max-width: 43%;
  }
}
</style>
