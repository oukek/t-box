<script setup lang="ts">
import type { getApplication } from '../../applications'
import type { dockStatus } from '../../dock/status'
import LauncherIcon from '@t-box/ui-kit/LauncherIcon.vue'

defineProps<{ app?: ReturnType<typeof getApplication>, status: ReturnType<typeof dockStatus> }>()
</script>

<template>
  <span class="dock-icon" aria-hidden="true">
    <LauncherIcon
      :icon="app?.icon || 'apps'"
      :icon-variant="app?.iconVariant"
      :icon-asset="app?.iconAsset"
    />
    <span v-if="status.unread" class="dock-unread">{{ status.unread > 99 ? '99+' : status.unread }}</span>
    <span
      v-if="status.state"
      class="dock-state"
      :data-state="status.state"
    >{{ status.state === 'error' ? '!' : status.state === 'paused' ? 'Ⅱ' : '' }}</span>
    <span v-if="status.progress !== undefined" class="dock-progress">
      <span :style="{ width: status.progress + '%' }" />
    </span>
  </span>
</template>

<style scoped>
.dock-icon {
  position: relative;
  display: inline-grid;
  flex: none;
  pointer-events: none;
}
.dock-icon .launcher-icon {
  --icon-size: var(--dock-icon-size, 31px);
}
.dock-unread,
.dock-state {
  position: absolute;
  display: grid;
  place-items: center;
  box-sizing: border-box;
  border: 1px solid #ffffffdc;
  border-radius: 20px;
  color: white;
  font:
    700 10px/1 system-ui,
    sans-serif;
  font-variant-numeric: tabular-nums;
  box-shadow: 0 1px 3px #10233538;
}
.dock-unread {
  top: -6px;
  right: -6px;
  min-width: 17px;
  height: 17px;
  padding: 0 3px;
  background: #ce3045;
}
.dock-state {
  left: -5px;
  bottom: 0;
  width: 14px;
  height: 14px;
  background: #137568;
}
.dock-state[data-state='busy']::after {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  border: 1.5px solid white;
  border-right-color: transparent;
}
@media (prefers-reduced-motion: no-preference) {
  .dock-state[data-state='busy']::after {
    animation: dock-spin 1s linear infinite;
  }
}
@keyframes dock-spin {
  to {
    transform: rotate(360deg);
  }
}
.dock-state[data-state='paused'] {
  background: #995406;
  font-size: 8px;
}
.dock-state[data-state='error'] {
  background: #ba2538;
}
.dock-progress {
  position: absolute;
  bottom: -4px;
  left: 0;
  right: 0;
  height: 3px;
  overflow: hidden;
  border-radius: 3px;
  background: #253342;
  box-shadow: 0 0 0 1px #ffffff80;
}
.dock-progress span {
  display: block;
  height: 100%;
  background: #69e9cf;
}
</style>
