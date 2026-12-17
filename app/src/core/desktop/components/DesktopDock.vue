<script setup lang="ts">
import type { AppWindow } from '../windows/windowWorkspace'
import { AppIcon } from '@t-box/ui-kit'
import { computed } from 'vue'
import { pinnedApplications } from '../../app-runtime/entryPoints'
import { getApplication } from '../../applications'
import { dockEntries } from '../../dock/entries'
import { useContextMenu } from '../context-menu/useContextMenu'
import DockIcon from './DockIcon.vue'

const props = defineProps<{ windows: AppWindow[], currentSpace: number, activeKey?: string }>()
const emit = defineEmits<{ launch: [id: string], resume: [item: AppWindow], close: [item: AppWindow], desktop: [], overview: [] }>()
const entries = computed(() => dockEntries(pinnedApplications.value, props.windows)
  .map((entry) => ({ ...entry, app: getApplication(entry.id) })))
const active = computed(() => props.windows.find((item) => item.key === props.activeKey))
const { showMenu } = useContextMenu()

function contextMenu(event: MouseEvent | KeyboardEvent, id: string, items: AppWindow[]) {
  const [first] = items
  const show = items.map((item) => ({
    label: items.length === 1 ? '显示窗口' : (item.title || getApplication(id)?.name || id),
    icon: 'right',
    checked: item.key === props.activeKey,
    action: () => emit('resume', item),
  }))
  showMenu(event, first
    ? [...show, { label: '关闭窗口', icon: 'close', danger: true, disabled: first.closing, action: () => emit('close', first) }]
    : [{ label: '打开', icon: 'right', action: () => launch(id) }], { type: 'dock', data: { appId: id } })
}

function launch(id: string, item?: AppWindow) {
  if (item) {
    emit('resume', item)
  } else {
    emit('launch', id)
  }
}
</script>

<template>
  <nav class="desktop-dock" aria-label="应用 Dock">
    <button
      type="button"
      :disabled="!activeKey && !windows.some((item) => item.display === 'visible')"
      :aria-pressed="!activeKey"
      :aria-label="activeKey ? '显示桌面' : '恢复窗口'"
      :title="activeKey ? '显示桌面' : '恢复窗口'"
      @click="emit('desktop')"
    ><AppIcon name="apps" :size="20" /></button>
    <button
      type="button"
      aria-label="窗口总览"
      :title="'窗口总览 · 工作区 ' + currentSpace"
      @click="emit('overview')"
    ><AppIcon name="copy" :size="20" /><small>{{ currentSpace }}</small></button>
    <div class="desktop-dock__apps">
      <button
        v-for="{ id, app, items, status } in entries"
        :key="id"
        type="button"
        :class="{ 'is-running': items.length, 'is-active': id === active?.appId, 'has-progress': status.progress !== undefined }"
        :aria-current="id === active?.appId ? 'true' : undefined"
        :aria-label="(app?.name || id) + (items.length > 1 ? `，${items.length} 个窗口` : items.length ? '，运行中' : '') + (status.label ? '，' + status.label : '')"
        :title="[app?.name || id, status.label].filter(Boolean).join(' · ')"
        @click="items.length > 1 ? contextMenu($event, id, items) : launch(id, items[0])"
        @contextmenu="contextMenu($event, id, items)"
        @keydown.context-menu="contextMenu($event, id, items)"
        @keydown.shift.f10="contextMenu($event, id, items)"
      ><DockIcon :app="app" :status="status" /></button>
    </div>
    <button
      v-if="active"
      type="button"
      :disabled="active.closing"
      aria-label="关闭当前应用"
      title="关闭当前应用"
      @click="emit('close', active)"
    ><AppIcon name="close" :size="17" /></button>
  </nav>
</template>

<style scoped>
.desktop-dock {
  position: fixed;
  z-index: 12;
  bottom: calc(var(--tbox-safe-bottom) + 6px);
  left: calc(
    50% +
      (var(--assistant-space-left) + var(--tbox-safe-left) - var(--assistant-space-right) - var(--tbox-safe-right)) / 2
  );
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 4px;
  max-width: calc(
    100% - var(--assistant-space-left) - var(--assistant-space-right) - var(--tbox-safe-left) - var(--tbox-safe-right) -
      20px
  );
  padding: 4px 7px;
  border: 1px solid #ffffff45;
  border-radius: 15px;
  color: #fff;
  background: #172a3ad9;
  box-shadow: 0 5px 20px #081a2e46;
  backdrop-filter: blur(18px);
}
.desktop-dock__apps {
  display: flex;
  min-width: 0;
  overflow: auto;
  scrollbar-width: none;
}
.desktop-dock button {
  position: relative;
  flex: none;
  display: grid;
  place-items: center;
  width: 46px;
  height: 46px;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: inherit;
  cursor: pointer;
}
.desktop-dock button:is(:hover, .is-active) {
  background: #ffffff25;
}
.desktop-dock small {
  position: absolute;
  bottom: 3px;
  right: 5px;
  font-size: 11px;
}
.desktop-dock button:disabled {
  opacity: 0.5;
  cursor: default;
}
.desktop-dock button:focus-visible {
  outline: 2px solid #a7edee;
  outline-offset: -2px;
}

.desktop-dock .is-running:not(.has-progress)::after {
  content: '';
  position: absolute;
  bottom: 2px;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: #e6f6ff;
}
.desktop-dock .is-active::after {
  width: 12px;
  border-radius: 3px;
  background: #8deddb;
}
</style>
