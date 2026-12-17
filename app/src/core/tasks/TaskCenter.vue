<script setup lang="ts">
import type { TaskRow } from './queue'
import { AppIcon, Modal } from '@t-box/ui-kit'
import ProgressBar from '@t-box/ui-kit/ProgressBar.vue'
import { computed, ref, watch } from 'vue'
import { getApplication } from '../applications'
import { request } from '../network'
import { identity } from '../session'
import { cancelTask, completedTask, openTask, reselectUpload, storageWarning, tasks } from './manager'

const nativeMobile = window.Capacitor?.isNativePlatform?.()
const open = ref(false)
const notice = ref('')
const labels = { upload: '上传', download: '下载', processing: '处理' }
interface RemoteTask {
  id: string
  appId: string
  kind: 'upload' | 'download'
  status: 'running' | 'waiting' | 'completed' | 'cancelled'
  progress: number
}
const states = { running: '其他设备执行中', waiting: '等待持有文件或已加入任务的设备上线', completed: '已完成', cancelled: '已取消' }
const feed = ref<RemoteTask[]>([])
const remote = computed(() => feed.value.filter((item) => !tasks.rows.some((row) => row.recipe?.claim?.lease?.id === item.id)))
watch([open, () => identity.token, () => identity.user?.id], ([visible, , user], _, cleanup) => {
  feed.value = []
  if (!visible || !user) {
    return
  }
  const controller = new AbortController()
  const { signal } = controller
  let timer: ReturnType<typeof setTimeout>
  async function refresh() {
    try {
      const { data } = await request<{ data: RemoteTask[] }>('/host/task-claims', { signal })
      if (!signal.aborted) {
        feed.value = data
      }
    } catch {
      if (!signal.aborted) {
        feed.value = []
      }
    }
    if (!signal.aborted) {
      timer = setTimeout(refresh, 3000)
    }
  }
  cleanup(() => {
    clearTimeout(timer)
    controller.abort()
  })
  void refresh()
})
const active = (row: TaskRow) => row.status === 'running' || row.status === 'queued'
const count = computed(() => tasks.rows.filter(active).length)
const failed = computed(() => tasks.rows.some((row) => row.status === 'failed'))
function clear() {
  for (const row of [...tasks.rows]) {
    if (!active(row)) {
      tasks.remove(row)
    }
  }
}
watch(() => identity.token, () => {
  open.value = false
  notice.value = ''
})
watch(completedTask, (row, _, cleanup) => {
  if (row) {
    const timer = setTimeout(() => {
      completedTask.value = undefined
    }, 6000)
    cleanup(() => clearTimeout(timer))
  }
})
async function selectAgain(row: TaskRow) {
  notice.value = ''
  try {
    await reselectUpload(row)
  } catch (cause) {
    if (!row.controller.signal.aborted) {
      notice.value = cause instanceof Error ? cause.message : '无法选择文件'
    }
  }
}
async function view(row: TaskRow) {
  completedTask.value = undefined
  notice.value = ''
  open.value = false
  try {
    await openTask(row)
  } catch (cause) {
    if (!row.controller.signal.aborted) {
      open.value = true
      notice.value = cause instanceof Error ? cause.message : '无法打开结果'
    }
  }
}
</script>

<template>
  <button
    class="desktop-action task-trigger"
    title="任务中心"
    aria-label="任务中心"
    @click="notice = ''; open = true"
  >
    <AppIcon name="task" :size="19" />
    <span v-if="count || failed">{{ count || '!' }}</span>
  </button>
  <Teleport to="body">
    <aside
      v-if="completedTask && !open"
      class="task-complete"
      role="status"
    >
      <button class="button button-secondary" @click="view(completedTask)">
        {{ completedTask.title }} 已完成 · 查看结果
      </button>
      <button
        class="icon-button"
        aria-label="关闭任务提示"
        @click="completedTask = undefined"
      >
        <AppIcon name="close" :size="16" />
      </button>
    </aside>
  </Teleport>
  <Modal
    :open="open"
    title="任务中心"
    @close="open = false"
  >
    <div class="task-list">
      <p v-if="count" class="muted">
        {{ nativeMobile ? '切到后台后系统可能暂停文件传输，返回方舟后继续。' : '关闭方舟或系统休眠后文件传输会暂停，已提交的服务端任务继续处理。' }}
        加入同一任务的设备可以接手分片传输，上传需持有相同文件。仅本机任务请返回原设备继续，处理中断后请先确认结果。
      </p>
      <p v-if="storageWarning" role="alert">本机无法保存任务，退出后可能无法恢复。</p>
      <p v-if="notice" role="alert">{{ notice }}</p>
      <article v-for="item in remote" :key="item.id">
        <strong>{{ getApplication(item.appId)?.name }} · {{ labels[item.kind] }}</strong>
        <small>{{ states[item.status] }} · {{ item.progress }}%</small>
        <ProgressBar
          v-if="item.status === 'running'"
          :aria-label="labels[item.kind]"
          :value="item.progress"
          max="100"
        />
      </article>
      <p v-if="!tasks.rows.length && !remote.length" class="muted">暂无任务</p>
      <article
        v-for="row in tasks.rows"
        :key="row.id"
        :aria-label="row.title"
      >
        <strong>{{ row.title }}</strong>
        <small>{{ getApplication(row.owner.appId)?.name }} · {{ labels[row.kind] }} · {{ row.stage }} {{ row.progress !== undefined && active(row) ? row.progress + '%' : '' }}</small>
        <ProgressBar
          v-if="active(row)"
          :aria-label="row.title"
          :value="row.progress"
          max="100"
        />
        <p v-if="row.error" role="alert">{{ row.error }}</p>
        <div class="task-actions">
          <button
            v-if="active(row)"
            class="button button-secondary"
            @click="cancelTask(row)"
          >{{ row.standby ? '退出等待' : row.waitingForNetwork && row.recipe?.claim ? '停止本机重试' : '取消' }}</button>
          <template v-else>
            <button class="button button-secondary" @click="tasks.remove(row)">移除</button>
            <button
              v-if="row.status === 'failed' && !row.run && row.kind === 'upload'"
              class="button"
              @click="selectAgain(row)"
            >重选原文件</button>
            <button
              v-if="row.status === 'failed' && row.run"
              class="button"
              @click="tasks.retry(row)"
            >重试</button>
            <button
              v-if="row.status === 'completed'"
              class="button"
              @click="view(row)"
            >{{ row.kind !== 'processing' ? '预览与另存为' : '查看结果' }}</button>
          </template>
        </div>
      </article>
    </div>
    <template #footer>
      <small class="muted">关窗后继续。重启后可恢复下载，上传需重选文件。换账号会清理任务。</small>
      <button
        v-if="tasks.rows.length > count"
        class="button button-secondary"
        @click="clear"
      >清理已结束</button>
    </template>
  </Modal>
</template>

<style scoped>
.task-complete {
  position: fixed;
  z-index: 149;
  top: calc(var(--tbox-toast-anchor) + 12px);
  right: max(16px, var(--tbox-safe-right));
  display: flex;
  max-width: min(360px, 90vw);
  align-items: center;
  background: var(--surface);
  border-radius: 12px;
}
.task-complete .button {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.task-trigger {
  position: relative;
}
.task-trigger span {
  position: absolute;
  right: -2px;
  top: 0;
  color: white;
  background: var(--accent, #276c64);
  border-radius: 12px;
  min-width: 16px;
  font: 600 11px/16px system-ui;
}
.task-list article {
  display: grid;
  gap: 7px;
  padding-block: 14px;
  overflow-wrap: anywhere;
}
.task-list article + article {
  border-top: 1px solid var(--line);
}
.task-list small {
  opacity: 0.75;
}
.task-list .ark-progress {
  width: 100%;
}
.task-list [role='alert'] {
  margin: 0;
  color: var(--danger, #ba4737);
}
.task-actions {
  display: flex;
  gap: 8px;
  justify-content: end;
}
.task-actions button {
  padding: 5px 12px;
  min-height: 30px;
}
</style>
