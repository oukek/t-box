<script setup lang="ts">
import { BrandMark, useXlosDialog } from '@t-box/ui-kit'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { getApplication, presentApplication, runningApplication } from '../core/applications'
import { commandsFor } from '../core/commands/registry'
import { bridge } from '../core/desktop/quick/panel'
import { navigation, openApplicationSettings, openResources, openShortcuts } from '../core/navigation'
import { openSystemVersion } from '../core/web-release/systemVersion'
import ApplicationAboutDialog from './ApplicationAboutDialog.vue'

const props = defineProps<{ appId?: string, brand?: boolean }>()
const emit = defineEmits<{ overview: [], manage: [appId?: string] }>()
const menuId = useId()
const root = ref<HTMLElement>()
const rows = computed(() => props.appId ? commandsFor(navigation.windowKey) : [])
const modifier = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+'
const expanded = ref(false)
const dialog = useXlosDialog({ ApplicationAboutDialog }, { defaultScope: 'desktop' })
let about: ReturnType<typeof dialog.getSingle> | undefined
const title = computed(() => props.appId ? getApplication(props.appId)?.name || '应用' : 'T方舟')
function close() {
  expanded.value = false
}
async function expand() {
  expanded.value = true
  await nextTick()
  root.value?.querySelector<HTMLButtonElement>('[role=menuitem]')?.focus()
}
function move(direction: number) {
  const items = [...(root.value?.querySelectorAll<HTMLButtonElement>('[role=menuitem]') ?? [])]
  const index = items.findIndex((item) => item === document.activeElement)
  items[(index + direction + items.length) % items.length]?.focus()
}
function showAbout() {
  const manifest = props.appId ? runningApplication(props.appId, navigation.windowKey ?? props.appId) : undefined
  const application = manifest ? presentApplication(manifest) : (props.appId ? getApplication(props.appId) : undefined)
  const version = props.appId ? manifest?.version || '' : __APP_VERSION__
  close()
  const instance = dialog.getSingle('ApplicationAboutDialog')
  about = instance
  instance.off('updates').on('updates', () => void instance.close().then(openSystemVersion))
  void instance.show({ application, version, title: title.value, brand: props.brand }, { title: `关于 ${title.value}` })
}
function outside(event: PointerEvent) {
  if (!root.value?.contains(event.target as Node)) {
    close()
  }
}
watch([() => props.appId, () => navigation.windowKey], () => {
  close()
  void about?.close()
})
onMounted(() => document.addEventListener('pointerdown', outside, true))
onBeforeUnmount(() => document.removeEventListener('pointerdown', outside, true))
</script>

<template>
  <div
    ref="root"
    class="application-menu"
    @keydown.esc.stop.prevent="close()"
    @focusout="!root?.contains($event.relatedTarget as Node | null) && close()"
  >
    <button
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
      @keydown.down.prevent="move(1)"
      @keydown.up.prevent="move(-1)"
    >
      <button
        v-for="row in rows"
        :key="row.id"
        role="menuitem"
        @click="close(), row.execute()"
      >
        <span>{{ row.title }}</span>
        <kbd v-if="row.shortcut">{{ row.shortcut.replace('Mod+', modifier) }}</kbd>
      </button>
      <button
        v-if="brand"
        role="menuitem"
        @click="close(), openApplicationSettings()"
      >应用设置</button>
      <button
        v-if="brand && bridge"
        role="menuitem"
        @click="close(), openShortcuts()"
      >菜单栏与快捷键</button>
      <button
        v-if="brand"
        role="menuitem"
        @click="close(), emit('overview')"
      >窗口总览</button>
      <button
        v-if="brand"
        role="menuitem"
        @click="close(), openResources()"
      >我的文件</button>
      <button role="menuitem" @click="close(), emit('manage', appId)">{{ brand ? '应用管理中心' : '管理此应用' }}</button>
      <button
        role="menuitem"
        @click="showAbout"
      >关于 {{ title }}</button>
      <button
        v-if="brand && bridge"
        role="menuitem"
        @click="close(), bridge.postMessage({ method: 'quit' })"
      >退出方舟</button>
    </div>
  </div>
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
  color: var(--ink, #203447);
  width: max-content;
  max-width: min(320px, 90vw);
  min-width: 210px;
  max-height: 75dvh;
  overflow: auto;
  padding: 5px;
  background: #fff;
  border: 1px solid #dce3de;
  border-radius: 8px;
  box-shadow: 0 10px 30px #142e3020;
}
.application-menu-panel button {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 18px;
  overflow-wrap: anywhere;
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
.application-menu-panel kbd {
  color: #587066;
  font: inherit;
  font-size: 0.9em;
  white-space: nowrap;
}
.application-menu-panel button + button:last-child {
  border-top: 1px solid #e4eae6;
}
.application-menu-panel button:hover {
  background: #edf3ee;
}
.application-menu button:focus-visible {
  outline: 2px solid #3b7859;
  outline-offset: 2px;
}
</style>
