<script setup lang="ts">
import type { AppWindow } from '../desktop/windows/windowWorkspace'
import { AppIcon, Modal } from '@t-box/ui-kit'
import LauncherIcon from '@t-box/ui-kit/LauncherIcon.vue'
import { computed, nextTick, ref } from 'vue'
import { getApplication } from '../applications'
import { settingsFor } from './registry'

const props = defineProps<{ windows: AppWindow[], activeKey?: string }>()
const emit = defineEmits<{ activate: [item: AppWindow], close: [] }>()
const groups = computed(() => settingsFor(props.windows, props.activeKey).map((group) => ({ ...group, app: getApplication(group.appId) })))
const error = ref('')
async function jump(item: AppWindow, open: () => boolean) {
  if (!props.windows.includes(item)) {
    return
  }
  emit('activate', item)
  await nextTick()
  if (props.windows.includes(item) && open()) {
    emit('close')
  } else {
    error.value = '设置入口已失效，请重新选择。'
  }
}
</script>

<template>
  <Modal
    open
    title="应用设置"
    @close="emit('close')"
  >
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="!groups.length" class="muted">暂无设置入口。打开支持此功能的应用后，可在这里调整设置。</p>
    <section v-for="{ appId, app, rows } in groups" :key="appId">
      <h3>
        <LauncherIcon
          :icon="app?.icon || 'apps'"
          :icon-asset="app?.iconAsset"
          :icon-variant="app?.iconVariant"
        />
        {{ app?.name || appId }}
      </h3>
      <button
        v-for="{ item, entry } in rows"
        :key="entry.id"
        :aria-label="(app?.name || appId) + ' · ' + entry.title"
        @click="jump(item, entry.open)"
      >
        <span>{{ entry.title }}</span>
        <AppIcon name="right" :size="16" />
      </button>
    </section>
  </Modal>
</template>

<style scoped>
section + section {
  border-top: 1px solid var(--border, #dfe7e5);
  margin-top: 12px;
  padding-top: 14px;
}
h3,
button {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 14px;
  overflow-wrap: anywhere;
}
h3 {
  margin: 0 4px 4px;
}
.launcher-icon {
  --icon-size: 28px;
}
button {
  color: inherit;
  background: transparent;
  border: 0;
  border-radius: 8px;
  width: 100%;
  padding: 10px 8px 10px 42px;
  text-align: left;
  justify-content: space-between;
  cursor: pointer;
}
button:hover {
  background: #edf6f2;
}
p {
  font-size: 14px;
  line-height: 1.6;
}
</style>
