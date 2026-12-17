<script setup lang="ts">
import { Modal } from '@t-box/ui-kit'
import { computed, ref, shallowRef, watch } from 'vue'
import { syncJobs } from '../../app-runtime/database/sync'
import { identity } from '../../session'

const props = defineProps<{ appId: string }>()
const labels = { idle: '已同步', offline: '等待联网', syncing: '正在同步', conflict: '需要处理', failed: '同步失败' }
const jobs = computed(() => [...syncJobs].filter(([, job]) => job.binding.appId === props.appId && job.binding.userId === identity.user?.id && job.active))
const review = shallowRef<{ job: string, key: string, id: string, local: string, remote: string }>()
const busy = ref(false)
const error = ref('')
const describe = (value: unknown) => value === null ? '已删除' : JSON.stringify(value, null, 2)
let epoch = 0
function dismiss() {
  epoch++
  review.value = undefined
  busy.value = false
  error.value = ''
}
watch(jobs, dismiss, { flush: 'sync' })
async function inspect(job: string, key: string, id: string) {
  const started = ++epoch
  error.value = ''
  try {
    const data = await syncJobs.get(job)?.conflict(key)
    if (started === epoch && data) {
      review.value = { job, key, id, local: describe(data.local), remote: describe(data.remote) }
    }
  } catch {
    if (started === epoch) {
      error.value = '记录已变化，请重新查看'
    }
  }
}
async function resolve(choice: 'local' | 'remote') {
  const item = review.value
  if (!item || busy.value) {
    return
  }
  const started = epoch
  busy.value = true
  try {
    await syncJobs.get(item.job)?.resolve(item.key, choice)
    if (started === epoch) {
      dismiss()
    }
  } catch {
    if (started === epoch) {
      busy.value = false
      error.value = '暂时无法应用所选版本，请关闭后重新查看'
    }
  }
}
</script>

<template>
  <section v-if="jobs.length" class="sync">
    <h3>离线同步中心</h3>
    <div
      v-for="[key, job] in jobs"
      :key="key"
      class="group"
    >
      <div class="row">
        <span>{{ job.rule.name }} / {{ job.rule.collection }}</span>
        <button
          class="button button-secondary"
          :disabled="job.state.phase === 'syncing'"
          @click="job.wake()"
        >
          {{ job.state.phase === 'failed' ? '重试' : '立即同步' }}
        </button>
      </div>
      <p role="status">{{ labels[job.state.phase] }} · {{ job.state.pending }} 条待处理</p>
      <div
        v-for="item in job.state.conflicts"
        :key="item.key"
        class="row"
      >
        <span>记录 {{ item.id }}</span>
        <button class="button button-secondary" @click="inspect(key, item.key, item.id)">查看冲突</button>
      </div>
    </div>
    <p v-if="error && !review" role="alert">{{ error }}</p>
    <Modal
      v-if="review"
      open
      title="选择保留的版本"
      @close="dismiss"
    >
      <p>记录 {{ review.id }} 在两端都有修改。选择后将替换另一端的内容。</p>
      <strong>本机版本</strong>
      <pre>{{ review.local }}</pre>
      <strong>云端版本</strong>
      <pre>{{ review.remote }}</pre>
      <p v-if="error" role="alert">{{ error }}</p>
      <template #footer>
        <button
          class="button button-secondary"
          :disabled="busy"
          @click="dismiss"
        >取消</button>
        <button
          class="button button-secondary"
          :disabled="busy"
          @click="resolve('remote')"
        >保留云端</button>
        <button
          class="button button-secondary"
          :disabled="busy"
          @click="resolve('local')"
        >保留本机</button>
      </template>
    </Modal>
  </section>
</template>

<style scoped>
.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  overflow-wrap: anywhere;
}
.group {
  padding-block: 8px;
  border-bottom: 1px solid color-mix(in srgb, currentColor 12%, transparent);
}
.group p {
  margin: 4px 0;
  font-size: 13px;
  opacity: 0.8;
}
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 24vh;
  overflow: auto;
  padding: 10px;
  background: color-mix(in srgb, currentColor 5%, transparent);
  border-radius: 8px;
}
</style>
