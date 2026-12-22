<script setup lang="ts">
import type { DeviceCapability, DevicePermission } from '@t-box/app-contracts'
import type { CameraPermission } from '@t-box/capacitor-file-picker'
import { deviceCapabilities, deviceCapabilityLabels } from '@t-box/app-contracts'
import { AppIcon, Modal } from '@t-box/ui-kit'
import { onMounted, onUnmounted, ref, watch } from 'vue'
import { applicationModules } from '../../applications/registry'
import { appCatalog } from '../app-runtime/catalog'
import { macPermissions } from '../desktop/quick/panel'
import { isNativeIos } from '../platform'
import { identity } from '../session'
import { changeDeviceGrant, deviceGrants, deviceGrantsChanged, devicePlatform, deviceSystemPermission, supportedDeviceCapabilities } from './adapter'
import { readCameraPermission, useCameraSettings } from './camera-permission'
import { devicePolicy } from './capabilityStatus'
import FilePermissions from './FilePermissions.vue'
import { deviceScope } from './host'
import { readSystemNotificationPermission } from './notifications'

const props = defineProps<{ appId?: string }>()

interface PermissionRow {
  scope: string
  name: string
  capabilities: DeviceCapability[]
  granted: string[]
  declared: DeviceCapability[]
  installed: DeviceCapability[]
}
const rows = ref<PermissionRow[]>([])
const error = ref('')
const busy = ref(false)
const loading = ref(false)
const supported = ref<string[]>()
let loads = 0
const nativeIos = isNativeIos()
const nativeMac = devicePlatform() === 'macos'
const cameraPermission = ref<CameraPermission>()
const calendarRead = ref<DevicePermission>()
const calendarWrite = ref<DevicePermission>()
const notificationPermission = ref<DevicePermission>()
const permissionLabels: Record<DevicePermission, string> = {
  prompt: '尚未请求',
  granted: '已允许',
  denied: '未允许',
  restricted: '受系统限制',
  unavailable: '在系统设置中查看',
}
const { opening, settingsError, openSettings } = useCameraSettings()

function statusLabel(row: PermissionRow, capability: DeviceCapability) {
  if (!row.declared.includes(capability)) {
    return '声明已移除'
  }
  if (!row.installed.includes(capability)) {
    return '安装未授权'
  }
  if (supported.value && !supported.value.includes(capability)) {
    return '当前设备不支持'
  }
  return row.granted.includes(capability) ? '已授权' : '未授权'
}

async function refreshSystemPermissions() {
  const [camera, notifications, read, write] = await Promise.all([
    nativeIos ? readCameraPermission() : undefined,
    readSystemNotificationPermission(),
    deviceSystemPermission('calendar.list'),
    deviceSystemPermission('calendar.create'),
  ])
  calendarRead.value = read
  calendarWrite.value = write
  cameraPermission.value = camera
  notificationPermission.value = notifications
}
async function openMacPermissions() {
  const show = macPermissions.value
  if (!show || opening.value) {
    return
  }
  opening.value = true
  settingsError.value = ''
  try {
    if (!await show() && macPermissions.value === show) {
      settingsError.value = '请先完成 Mac 工具中的当前操作，再打开系统权限。'
    }
  } catch {
    if (macPermissions.value === show) {
      settingsError.value = '暂时无法打开 Mac 工具。也可以在方舟快速启动中搜索“系统权限”。'
    }
  } finally {
    opening.value = false
  }
}

async function systemSettings() {
  if (nativeIos) {
    return openSettings()
  }
  opening.value = true
  settingsError.value = ''
  try {
    const { invoke } = await import('@tauri-apps/api/core')
    await invoke('open_notification_settings', { key: window.__TBOX_DESKTOP_KEY__ })
  } catch {
    settingsError.value = '请在系统设置的「通知」中找到方舟。'
  } finally {
    opening.value = false
  }
}

async function load() {
  const started = ++loads
  const account = identity.user?.id
  loading.value = true
  error.value = ''
  try {
    const owners = props.appId ? [account] : account ? [account, undefined] : [undefined]
    const applications = new Map([...applicationModules.map((module) => [module.manifest.id, module.manifest.name] as const), ...appCatalog.entries.map((entry) => [entry.release.appId, (entry.installedRelease ?? entry.release).manifest.name] as const)])
    const grants = Promise.all([...applications].filter(([id]) => !props.appId || id === props.appId).flatMap(([id, name]) => owners.map(async (owner) => {
      const entry = appCatalog.entries.find((item) => item.release.appId === id)
      const scope = deviceScope(owner, id, entry?.installation?.generation)
      const granted = await deviceGrants(scope)
      const bundled = applicationModules.find((app) => app.manifest.id === id)?.sdk?.deviceCapabilities ?? []
      const { declared, installed } = devicePolicy(entry, appCatalog.stale, bundled)
      const capabilities = deviceCapabilities.filter((key) => granted.includes(key) || (owner === account && entry?.installation?.status === 'active' && declared.includes(key)))
      return { scope, name: `${name}${!owner && account ? ' · 本地模式' : ''}`, capabilities, granted, declared, installed }
    })))
    const [result, available] = await Promise.all([grants, supportedDeviceCapabilities().catch(() => undefined)])
    if (started === loads && account === identity.user?.id) {
      rows.value = result.filter((row) => row.capabilities.length)
      supported.value = available
    }
  } catch (cause) {
    if (started === loads) {
      error.value = cause instanceof Error ? cause.message : '设备权限读取失败'
    }
  } finally {
    if (started === loads) {
      loading.value = false
    }
  }
}
async function revoke(scope: string, capability: DeviceCapability) {
  if (busy.value || !rows.value.some((row) => row.scope === scope && row.granted.includes(capability))) {
    return
  }
  busy.value = true
  try {
    await changeDeviceGrant(scope, [capability], false)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '撤销失败'
  } finally {
    busy.value = false
  }
}
watch([() => identity.user?.id, () => props.appId], () => {
  rows.value = []
  void load()
}, { immediate: true, flush: 'sync' })
watch(() => appCatalog.revision, load)
onMounted(() => {
  window.addEventListener(deviceGrantsChanged, load)
  window.addEventListener('storage', load)
  window.addEventListener('focus', load)
  if (!props.appId && (nativeIos || nativeMac)) {
    void refreshSystemPermissions()
    document.addEventListener('visibilitychange', refreshSystemPermissions)
    window.addEventListener('focus', refreshSystemPermissions)
  }
})
onUnmounted(() => {
  loads++
  window.removeEventListener(deviceGrantsChanged, load)
  window.removeEventListener('storage', load)
  window.removeEventListener('focus', load)
  document.removeEventListener('visibilitychange', refreshSystemPermissions)
  window.removeEventListener('focus', refreshSystemPermissions)
})
</script>

<template>
  <section class="device-permissions-page">
    <article v-if="!appId && (nativeIos || nativeMac)" class="permission-group system-permission-group">
      <h2>系统权限</h2>
      <div v-if="nativeIos" class="permission-row">
        <span>相机 <small class="muted">{{ permissionLabels[cameraPermission ?? 'unavailable'] }}</small></span>
      </div>
      <div v-if="nativeIos" class="permission-row">
        <span>日历 <small class="muted">读取 · {{ permissionLabels[calendarRead ?? 'unavailable'] }} · 写入 · {{ permissionLabels[calendarWrite ?? 'unavailable'] }}</small></span>
      </div>
      <div class="permission-row">
        <span>通知 <small class="muted">{{ permissionLabels[notificationPermission ?? 'unavailable'] }}</small></span>
        <button
          type="button"
          class="button button-secondary"
          :disabled="opening"
          @click="systemSettings"
        >{{ nativeMac ? '打开通知设置' : '打开系统设置' }}</button>
      </div>
      <div v-if="nativeMac && macPermissions" class="permission-row">
        <span>Mac 工具 <small class="muted">完全磁盘访问、文件夹、照片与录屏等</small></span>
        <button
          type="button"
          class="button button-secondary"
          :disabled="opening"
          @click="openMacPermissions"
        >管理权限</button>
      </div>
      <p v-if="nativeIos" class="muted">若打开的是设置首页，请在「设置 → App → T方舟」中调整权限。相机也可在「隐私与安全性 → 相机」中开启。</p>
      <p v-if="nativeMac && notificationPermission === 'denied'" class="muted">可在「系统设置 → 通知」中重新允许方舟发送通知。</p>
      <p v-if="cameraPermission === 'prompt'" class="muted">首次拍照时，iOS 会询问是否允许访问相机。</p>
      <Modal
        :open="!!settingsError"
        title="未能打开设置"
        @close="settingsError = ''"
      >
        <p role="alert">{{ settingsError }}</p>
        <template #footer>
          <button
            type="button"
            class="button"
            @click="settingsError = ''"
          >知道了</button>
        </template>
      </Modal>
    </article>
    <p v-else-if="!appId" class="muted">浏览器权限请在地址栏的网站设置中调整。</p>
    <p v-if="!appId" class="muted">按应用授权，仅在本机生效。撤销后，再次使用会重新询问。</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <p
      v-else-if="loading && !rows.length"
      class="muted"
      role="status"
    >正在读取设备权限…</p>
    <p v-else-if="!rows.length" class="muted">暂无应用设备权限。</p>
    <article
      v-for="row in rows"
      :key="row.scope"
      class="permission-group"
    >
      <h2 v-if="!appId">{{ row.name }}</h2>
      <div
        v-for="capability in row.capabilities"
        :key="capability"
        class="permission-row"
      >
        <span>
          <AppIcon
            v-if="row.granted.includes(capability)"
            name="check"
            :size="16"
          />
          {{ deviceCapabilityLabels[capability] }}
          <small class="muted">{{ statusLabel(row, capability) }}</small>
        </span>
        <button
          v-if="row.granted.includes(capability)"
          class="button button-secondary"
          :disabled="busy"
          @click="revoke(row.scope, capability)"
        >撤销</button>
      </div>
    </article>
    <FilePermissions v-if="!appId" />
  </section>
</template>

<style scoped>
.device-permissions-page {
  width: 100%;
  box-sizing: border-box;
  margin: auto;
  padding: 16px;
}
.device-permissions-page > p {
  font-size: 13px;
  line-height: 1.7;
}
.permission-group {
  border: 1px solid var(--border, #e4e8ec);
  border-radius: 16px;
  margin-top: 16px;
  padding: 16px;
}
.permission-group h2 {
  font-size: 15px;
  margin: 0 0 8px;
}
.system-permission-group {
  margin-top: 0;
}
.system-permission-group p {
  margin: 0;
  font-size: 13px;
}
.permission-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 0;
  gap: 12px;
}
.permission-row > span {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 14px;
}
</style>
