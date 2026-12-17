<script setup lang="ts">
import { SdkErrorCode } from '@t-box/app-sdk'
import { Modal } from '@t-box/ui-kit'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { appCatalog } from '../app-runtime/catalog'
import { sweepShareCache } from '../app-runtime/shareCache'
import { request } from '../network'
import { identity } from '../session'
import { tasks } from '../tasks/manager'

interface RetainedFile { id: string, name: string, size: number, createdAt: string }
interface FilePage { generation: number, items: RetainedFile[], next?: string }
const applications = computed(() => appCatalog.entries.flatMap((entry) => {
  const install = entry.installation
  const release = entry.installedRelease ?? entry.release
  return !entry.localOnly && install?.status === 'active' && install.grants.includes('files') && release.permissions.includes('files')
    ? [{ id: release.appId, name: release.manifest.name, generation: install.generation }]
    : []
}))
const selected = ref<(typeof applications.value)[number]>()
const items = ref<RetainedFile[]>([])
const next = ref<string>()
const busy = ref(false)
const error = ref('')
const notice = ref('')
let controller: AbortController | undefined

function close() {
  controller?.abort()
  selected.value = undefined
  items.value = []
  next.value = undefined
  busy.value = false
  error.value = ''
}
watch([() => identity.user?.id, () => appCatalog.revision], () => {
  close()
  notice.value = ''
}, { flush: 'sync' })
onBeforeUnmount(close)

async function manage(file?: RetainedFile) {
  const app = selected.value
  if (!app || busy.value) {
    return
  }
  controller = new AbortController()
  const { signal } = controller
  const path = '/host/file-grants/' + encodeURIComponent(app.id)
  busy.value = true
  error.value = ''
  try {
    if (file) {
      await request(path + '/' + encodeURIComponent(file.id), { method: 'POST', body: JSON.stringify({ generation: app.generation }), signal })
      signal.throwIfAborted()
      items.value = items.value.filter((item) => item.id !== file.id)
      notice.value = '已允许' + app.name + '读取「' + file.name + '」'
    } else {
      const { data } = await request<{ data: FilePage }>(path + (next.value ? '?after=' + encodeURIComponent(next.value) : ''), { signal })
      signal.throwIfAborted()
      if (data.generation !== app.generation) {
        throw SdkErrorCode.APP_RUNTIME_EXPIRED('应用已重新安装，请刷新后重试')
      }
      items.value.push(...data.items)
      next.value = data.next
    }
  } catch (cause) {
    if (!signal.aborted) {
      error.value = cause instanceof Error ? cause.message : '操作失败，请重试'
    }
  } finally {
    if (!signal.aborted) {
      busy.value = false
    }
  }
}

async function clearCopies() {
  const account = identity.user?.id
  tasks.clearFileCache()
  try {
    await sweepShareCache()
    if (account === identity.user?.id) {
      notice.value = '已清理任务文件缓存和过期分享'
    }
  } catch {
    notice.value = '任务文件缓存已清理，过期分享清理失败'
  }
}
</script>

<template>
  <article class="files">
    <h2>文件与临时副本</h2>
    <div class="row">
      <span>清理已完成任务的文件缓存和过期分享，保留文档、附件和下载进度。</span>
      <button class="button button-secondary" @click="clearCopies">清理缓存</button>
    </div>
    <p v-if="applications.length" class="muted">重新安装后，可逐个授权应用读取当前账号保留的文件。</p>
    <div
      v-for="app in applications"
      :key="app.id"
      class="row"
    >
      <span>{{ app.name }}</span>
      <button class="button button-secondary" @click="selected = app; notice = ''; manage()">查看保留文件</button>
    </div>
    <p v-if="notice && !selected" role="status">{{ notice }}</p>
  </article>
  <Modal
    :open="!!selected"
    :title="(selected?.name ?? '') + ' · 保留文件'"
    @close="close"
  >
    <p class="muted">授权后，该应用可在当前安装期间读取所选文件。卸载后授权失效。</p>
    <p v-if="selected && notice" role="status">{{ notice }}</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="!busy && !items.length && !next && !error">没有待授权的文件</p>
    <div
      v-for="file in items"
      :key="file.id"
      class="row"
    >
      <span>{{ file.name }}<small class="muted">{{ new Date(file.createdAt).toLocaleString() }} · {{ Math.ceil(file.size / 1024) }} KB</small></span>
      <button
        class="button"
        :disabled="busy"
        @click="manage(file)"
      >允许读取</button>
    </div>
    <p v-if="busy" role="status">处理中…</p>
    <button
      v-else-if="next || (error && !items.length)"
      class="button button-secondary"
      @click="manage()"
    >{{ error ? '重试' : '加载更多' }}</button>
  </Modal>
</template>

<style scoped>
.files {
  margin-top: 16px;
  padding: 16px;
  border: 1px solid var(--border, #e4e8ec);
  border-radius: 16px;
}
.files h2 {
  margin: 0 0 8px;
  font-size: 15px;
}
.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 0;
  font-size: 14px;
}
.row span {
  overflow-wrap: anywhere;
  min-width: 0;
}
.row small {
  display: block;
  margin-top: 4px;
}
.row button {
  flex: none;
}
</style>
