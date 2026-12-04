<script setup lang="ts">
import type { ApplicationManifest } from '@t-box/app-contracts'
import { BrandMark, Modal } from '@t-box/ui-kit'
import LauncherIcon from '@t-box/ui-kit/LauncherIcon.vue'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { applicationModules } from '../applications/registry'
import { runningManifests } from '../core/app-runtime/runningManifest'
import { getApplication, presentApplication } from '../core/applications'
import { openSystemVersion } from '../core/web-release/systemVersion'

const props = defineProps<{ appId?: string, brand?: boolean }>()
const menuId = useId()
const root = ref<HTMLElement>()
const trigger = ref<HTMLButtonElement>()
const action = ref<HTMLButtonElement>()
const expanded = ref(false)
const about = ref(false)
const selected = ref<ApplicationManifest>()
const selectedVersion = ref('')
const title = computed(() => props.appId ? getApplication(props.appId)?.name || '应用' : 'T方舟')
function close(restore = false) {
  expanded.value = false
  if (restore) {
    trigger.value?.focus()
  }
}
async function expand() {
  expanded.value = true
  await nextTick()
  action.value?.focus()
}
function showAbout() {
  // Read application-owned metadata; the shell never supplies per-app copy.
  const module = applicationModules.find((row) => row.manifest.id === props.appId)
  const manifest = props.appId ? runningManifests.get(props.appId) || (module?.installation.kind === 'system' && module.navigation !== 'shell' ? module.manifest : undefined) : undefined
  selected.value = manifest ? presentApplication(manifest) : (props.appId ? getApplication(props.appId) : undefined)
  selectedVersion.value = props.appId ? manifest?.version || '' : __APP_VERSION__
  close(true)
  about.value = true
}
function outside(event: PointerEvent) {
  if (!root.value?.contains(event.target as Node)) {
    close()
  }
}
watch(() => props.appId, () => {
  close()
  about.value = false
})
onMounted(() => document.addEventListener('pointerdown', outside, true))
onBeforeUnmount(() => document.removeEventListener('pointerdown', outside, true))
function checkUpdates() {
  about.value = false
  openSystemVersion()
}
</script>

<template>
  <div
    ref="root"
    class="application-menu"
    @keydown.esc.stop.prevent="close(true)"
  >
    <button
      ref="trigger"
      class="application-menu-trigger"
      :aria-expanded="expanded"
      :aria-controls="menuId"
      aria-haspopup="menu"
      @click="expanded = !expanded"
      @keydown.down.prevent="expand"
    ><BrandMark v-if="brand" class="desktop-brand-mark" />{{ title }}</button>
    <div
      v-if="expanded"
      :id="menuId"
      role="menu"
      class="application-menu-panel"
    >
      <button
        ref="action"
        role="menuitem"
        @click="showAbout"
        @keydown.up.prevent="close(true)"
      >关于 {{ title }}</button>
    </div>
  </div>
  <Modal
    :open="about"
    :title="`关于 ${selected?.name || 'T方舟'}`"
    @close="about = false"
  >
    <div class="application-about">
      <LauncherIcon
        v-if="selected"
        :app-id="selected.id"
        :icon="selected.icon"
        :icon-asset="selected.iconAsset"
        :icon-variant="selected.iconVariant"
      />
      <BrandMark v-else class="application-about-brand" />
      <h3>{{ selected?.name || 'T方舟' }}</h3>
      <p>{{ selectedVersion ? `当前版本 ${selectedVersion}` : '当前运行版本暂未读取' }}</p>
      <p v-if="selected?.description" class="application-about-description">{{ selected.description }}</p>
    </div>
    <template #footer>
      <button
        v-if="!selected"
        class="button button-secondary"
        @click="checkUpdates"
      >检查更新</button>
      <button class="button button-primary" @click="about = false">完成</button>
    </template>
  </Modal>
</template>

<style scoped>
.application-menu {
  position: relative;
  min-width: 0;
}
.application-menu-trigger {
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: 240px;
  min-height: 32px;
  padding: 4px 10px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
  overflow-wrap: anywhere;
}
.application-menu-trigger:hover,
.application-menu-trigger[aria-expanded='true'] {
  background: #193a2710;
}
.application-menu-panel {
  position: absolute;
  top: calc(100% + 5px);
  left: 0;
  width: max-content;
  max-width: min(320px, 90vw);
  min-width: 190px;
  padding: 5px;
  background: #fff;
  border: 1px solid #dce3de;
  border-radius: 8px;
  box-shadow: 0 10px 30px #142e3020;
}
.application-menu-panel button {
  display: block;
  width: 100%;
  padding: 10px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: inherit;
  text-align: left;
  font: inherit;
  cursor: pointer;
}
.application-menu-panel button:hover {
  background: #edf3ee;
}
.application-menu button:focus-visible {
  outline: 2px solid #3b7859;
  outline-offset: 2px;
}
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
.application-about-description {
  white-space: pre-line;
  line-height: 1.7;
}
</style>
