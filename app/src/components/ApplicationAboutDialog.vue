<script setup lang="ts">
import type { ApplicationManifest } from '@t-box/app-contracts'
import { BrandMark } from '@t-box/ui-kit'
import LauncherIcon from '@t-box/ui-kit/LauncherIcon.vue'

defineProps<{ application?: ApplicationManifest, version: string, title: string, brand?: boolean }>()
const emit = defineEmits<{ close: [], updates: [] }>()
</script>

<template>
  <div>
    <div class="application-about">
      <LauncherIcon
        v-if="application"
        :app-id="application.id"
        :icon="application.icon"
        :icon-asset="application.iconAsset"
        :icon-variant="application.iconVariant"
      />
      <BrandMark v-else class="application-about-brand" />
      <h3>{{ title }}</h3>
      <p>{{ version ? `当前版本 ${version}` : '当前运行版本暂未读取' }}</p>
      <p v-if="application?.description" class="application-about-description">{{ application.description }}</p>
    </div>
    <div class="application-about-actions">
      <button
        v-if="brand"
        class="button button-secondary"
        @click="emit('updates')"
      >检查更新</button>
      <button class="button button-primary" @click="emit('close')">完成</button>
    </div>
  </div>
</template>

<style scoped>
.application-about {
  text-align: center;
  padding: 8px 12px;
}
.application-about :deep(.launcher-icon),
.application-about-brand {
  width: 56px;
  height: 56px;
  margin: 0 auto;
}
.application-about h3 {
  font-size: 20px;
  margin: 16px 0 8px;
}
.application-about p {
  color: var(--muted);
  font-size: 13px;
}
.application-about-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 16px;
}
.application-about-description {
  white-space: pre-line;
  line-height: 1.7;
}
</style>
