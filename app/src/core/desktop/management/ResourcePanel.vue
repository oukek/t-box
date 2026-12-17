<script setup lang="ts">
import type { PackageInspection } from '../../app-runtime/resources/contracts'
import { SdkErrorCode } from '@t-box/app-sdk'
import { computed, onScopeDispose, ref, watch } from 'vue'
import { appCatalog } from '../../app-runtime/catalog'
import { localApplications } from '../../app-runtime/localApplications'
import { applicationResources as resources, runtimePackage } from '../../app-runtime/resources'
import { diagnostics } from '../../diagnostics'
import { identity } from '../../session'

const props = defineProps<{ appId: string, running: boolean, formatSize: (bytes: number) => string }>()
const entry = computed(() => appCatalog.entries.find((item) => item.release.appId === props.appId))
const local = computed(() => localApplications.releases.find((item) => item.appId === props.appId))
const target = computed(() => {
  const item = entry.value
  const install = item?.installation
  const release = install?.status === 'active' ? item?.installedRelease ?? item?.release : local.value
  if (!release || release.runtime.type !== 'web' || (install?.status === 'active' && install.releaseId !== release.releaseId)) {
    return
  }
  try {
    const pkg = runtimePackage({ ...release, ...release.runtime })
    const binding = item?.localBinding
    const scope = binding && install ? { subject: binding.subject, generation: install.generation } : undefined
    return pkg && { pkg, scope, version: release.manifest.version }
  } catch {
    return undefined
  }
})
function protect() {
  return [entry.value?.release, local.value].flatMap((release) => release?.runtime.type === 'web' && release.runtime.integrity ? [release.runtime.integrity.replace(/^sha256-/, '')] : [])
}

const info = ref<PackageInspection>()
const count = ref(0)
const busy = ref('')
const error = ref('')
const message = ref('')
const status = { ready: '校验通过', missing: '未保存完整资源', damaged: '资源已损坏', unsupported: '此版本暂不支持校验' }
let revision = 0
async function run(action: 'inspect' | 'repair' | 'clean') {
  const selected = target.value
  const id = ++revision
  const current = () => revision === id && !props.running
  const localRepair = info.value?.localRepair
  info.value = undefined
  message.value = error.value = busy.value = ''
  if (!selected) {
    return
  }
  const { pkg, scope } = selected
  const trace = diagnostics.open(pkg.appId, true).capture()
  busy.value = { inspect: '正在校验文件…', repair: '正在修复资源…', clean: '正在清理缓存…' }[action]
  try {
    if (action === 'repair' && current()) {
      trace.record('repair')
      if (!navigator.onLine && !localRepair) {
        throw SdkErrorCode.NETWORK_REQUIRED('请联网后再修复，已保留本机资源。')
      }
      await resources.repair(pkg, scope)
    } else if (action === 'clean' && current()) {
      await resources.clean(pkg, protect, current)
    }
    const result = await resources.inspect(pkg)
    if (id === revision) {
      if (result.state === 'damaged' || result.state === 'missing') {
        trace.record(result.state)
      } else if (result.state === 'ready') {
        trace.record(action === 'repair' ? 'repaired' : action === 'clean' ? 'clean' : 'verified')
      }
      info.value = result
      count.value = resources.disposable(pkg, protect()).length
      if (result.state === 'ready') {
        message.value = resources.isQuarantined(pkg, scope) ? '上次启动失败，请修复后重试。' : action === 'clean' ? '已清理多余缓存。' : action === 'repair' ? '资源已修复。' : ''
      }
    }
  } catch (cause) {
    if (id === revision) {
      trace.record(action === 'repair' ? 'repairFailed' : action === 'clean' ? 'cleanFailed' : 'inspectFailed', { error: cause })
      error.value = cause instanceof Error ? cause.message : action === 'repair' ? '资源修复失败，请检查网络后重试。' : '暂时无法维护离线资源，请重试。'
    }
  } finally {
    if (id === revision) {
      busy.value = ''
    }
  }
}
watch([target, () => identity.user?.id], () => run('inspect'), { immediate: true, flush: 'sync' })
onScopeDispose(() => revision++)
</script>

<template>
  <p v-if="!target">此应用没有可单独管理的离线包。</p>
  <div v-else class="resources">
    <div class="summary" aria-live="polite">
      <strong>{{ info?.bundled ? '内置包' : '资源包' }} {{ target.version }}</strong>
      <span v-if="typeof info?.bytes === 'number'">{{ formatSize(info.bytes) }}</span>
      <span :class="info?.state">{{ busy || (info && status[info.state]) }}</span>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="message" role="status">{{ message }}</p>
    <template v-if="info?.state === 'ready'">
      <p v-if="count || info.redundant">可清理{{ count ? ' ' + count + ' 个旧包' : '' }}{{ info.redundant ? ' ' + formatSize(info.redundant) + ' 重复缓存' : '' }}。保留当前包、回滚包和应用数据。</p>
      <p v-else>暂无可清理的缓存。</p>
    </template>
    <div class="actions">
      <button
        class="button button-secondary"
        :disabled="!!busy"
        @click="run('inspect')"
      >重新校验</button>
      <button
        v-if="info?.state !== 'unsupported' && !info?.bundled"
        class="button button-secondary"
        :disabled="running || !!busy"
        @click="run('repair')"
      >{{ info?.state === 'missing' && !info.localRepair ? '下载资源' : '修复资源' }}</button>
      <button
        v-if="info?.state === 'ready' && (count || info.redundant)"
        class="button button-secondary"
        :disabled="running || !!busy"
        @click="run('clean')"
      >清理缓存</button>
    </div>
    <p v-if="running">关闭此应用的所有窗口后可维护资源。</p>
  </div>
</template>

<style scoped>
.summary,
.actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 10px;
  font-variant-numeric: tabular-nums;
}
.summary span:last-child {
  margin-left: auto;
  font-size: 13px;
}
.ready {
  color: #126a59;
}
.damaged,
[role='alert'] {
  color: #aa382c;
}
.actions {
  margin-top: 8px;
}
.actions .button {
  font-size: 13px;
  padding: 6px 10px;
}
p {
  font-size: 12px;
  color: var(--muted);
  margin: 5px 0;
  line-height: 1.6;
}
</style>
