<script setup lang="ts">
import type { AppWindow } from '../windows/windowWorkspace'
import { AppIcon } from '@t-box/ui-kit'
import { computed, useTemplateRef, watch } from 'vue'
import AppSwitcher from '../../../components/AppSwitcher.vue'
import { getApplication } from '../../applications'
import { dockStatus } from '../../dock/status'
import { navigation } from '../../navigation'
import { identity } from '../../session'
import DockIcon from './DockIcon.vue'

const { windows } = defineProps<{ windows: AppWindow[], currentSpace: number, activeKey?: string }>()
const emit = defineEmits<{ resume: [item: AppWindow], close: [item: AppWindow], desktop: [], overview: [] }>()
const switcher = useTemplateRef<InstanceType<typeof AppSwitcher>>('switcher')
const runningApps = computed(() => windows.map((item) => ({ item, app: getApplication(item.appId), status: dockStatus([item]) })))
watch([() => identity.user?.id, () => navigation.revision], () => switcher.value?.close())
function resumeWindow(item: AppWindow) {
  switcher.value?.close()
  emit('resume', item)
}
function showDesktop() {
  switcher.value?.close()
  emit('desktop')
}
defineExpose({ bounds: () => switcher.value?.bounds() })
</script>

<template>
  <AppSwitcher ref="switcher" :compact="!!activeKey">
    <button
      class="switch-desktop"
      aria-label="窗口总览"
      @click="switcher?.close(), emit('overview')"
    >
      <AppIcon name="copy" :size="17" />窗口总览 · 工作区 {{ currentSpace }}
    </button>
    <button
      v-if="activeKey"
      class="switch-desktop"
      @click="showDesktop"
    ><AppIcon name="apps" :size="17" />收起到桌面</button>
    <div class="running-list">
      <div
        v-for="{ item, app, status } in runningApps"
        :key="item.id"
        class="running-row"
      >
        <button
          class="running-resume"
          :aria-label="[item.title || app?.name || item.appId, status.label, activeKey === item.key ? '当前' : ''].filter(Boolean).join('，')"
          @click="resumeWindow(item)"
        >
          <DockIcon :app="app" :status="status" />
          <span class="running-info">
            <span>{{ item.title || app?.name || item.appId }}</span>
            <span v-if="status.detail" class="running-status">{{ status.detail }}</span>
          </span>
          <small v-if="activeKey === item.key">当前</small>
        </button>
        <button
          class="running-close"
          :disabled="item.closing"
          :aria-label="'关闭' + (item.title || app?.name || item.appId)"
          @click="emit('close', item)"
        ><AppIcon name="close" :size="17" /></button>
      </div>
      <small v-if="windows.some((item) => item.closeError)" role="alert">请先在应用内保存或结束编辑，再关闭应用。</small>
    </div>
  </AppSwitcher>
</template>

<style scoped>
.running-resume {
  --dock-icon-size: 36px;
}
.running-info {
  display: grid;
  min-width: 0;
  gap: 3px;
}
.running-info span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.running-info .running-status {
  color: #526477;
  font-size: 12px;
  white-space: normal;
  overflow-wrap: anywhere;
}
.running-resume small {
  flex: none;
}
</style>
