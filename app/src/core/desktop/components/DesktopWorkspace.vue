<script setup lang="ts">
import { Modal } from '@t-box/ui-kit'
import FileTrigger from '@t-box/ui-kit/FileTrigger.vue'
import { ref, useTemplateRef } from 'vue'
import ApplicationsPage from '../../../features/applications/launcher/ApplicationsPage.vue'
import { useDesktopWallpaper } from '../../../features/applications/useDesktopWallpaper'
import { navigation } from '../../navigation'
import { identity } from '../../session'
import { hasWindowBar } from '../../viewport'
import { useContextMenu, useContextMenuProvider } from '../context-menu/useContextMenu'
import { useDesktopFileImport } from './useDesktopFileImport'

const props = defineProps<{ onDesktop: boolean, hasActiveWindow: boolean }>()
const workspace = useTemplateRef<HTMLElement>('workspace')
const wallpaperStyle = useDesktopWallpaper()
const files = useDesktopFileImport(() => props.onDesktop)
defineExpose({ focus: () => workspace.value?.focus() })

const confirmRefresh = ref(false)
const refreshing = ref(false)
const refreshError = ref('')
const { showMenu } = useContextMenu()
if (window.__TBOX_DESKTOP_KEY__) {
  useContextMenuProvider({
    id: 'desktop-system',
    order: 10,
    getItems(context) {
      return context.type === 'empty' ? [{ label: '刷新系统', icon: 'refresh', action: showSystemRefresh }] : []
    },
  })
}

function showSystemRefresh() {
  refreshError.value = ''
  confirmRefresh.value = true
}

function desktopContextMenu(event: MouseEvent | KeyboardEvent) {
  if (!props.onDesktop || (event as PointerEvent).pointerType === 'touch' || !(event.target instanceof Element) ||
    event.target.closest('button, a, input, textarea, [contenteditable], dialog, .desktop-feedback, .app-window')) {
    return
  }
  showMenu(event, [], { type: 'empty' })
}

async function refreshSystem() {
  refreshing.value = true
  refreshError.value = ''
  try {
    const { prepareApplicationsForSystemUpdate } = await import('../../app-runtime/bridge')
    await prepareApplicationsForSystemUpdate()
    location.reload()
  } catch (error) {
    refreshError.value = error instanceof Error ? error.message : '无法刷新方舟，请稍后重试。'
    refreshing.value = false
  }
}
</script>

<template>
  <main
    id="workspace"
    ref="workspace"
    class="workspace-plane"
    :class="{
      'workspace-plane--desktop': onDesktop,
      'workspace-plane--billing': ['wallet', 'recharge', 'pricing'].includes(
        navigation.screen,
      ),
    }"
    tabindex="-1"
    @contextmenu="desktopContextMenu"
    @keydown.context-menu.self="desktopContextMenu"
    @keydown.shift.f10.self="desktopContextMenu"
    @dragover="files.dragOver"
    @dragleave="files.dragLeave"
    @drop="files.drop"
  >
    <div
      v-if="onDesktop || hasWindowBar"
      class="desktop-wallpaper"
      :class="{ 'desktop-wallpaper--strip': !onDesktop }"
      :style="wallpaperStyle"
      aria-hidden="true"
    />
    <ApplicationsPage v-show="onDesktop" :inert="(!hasWindowBar && hasActiveWindow) || undefined">
      <template #controls>
        <FileTrigger
          v-if="onDesktop && (hasWindowBar || !hasActiveWindow) && identity.user"
          class="desktop-control"
          :select="files.selectFiles"
          source="files"
          multiple
          @files="files.openFiles"
          @error="files.error.value = $event"
        >打开本地文件</FileTrigger>
      </template>
    </ApplicationsPage>
    <slot />
    <div
      v-if="files.draggingFiles.value"
      class="desktop-file-drop"
      role="status"
    ><span>放开后选择接收应用</span></div>
    <p
      v-else-if="files.error.value"
      class="desktop-file-drop-error"
      role="alert"
    >{{ files.error.value }}</p>
  </main>
  <Modal
    :open="confirmRefresh"
    title="刷新系统"
    :busy="refreshing"
    @close="confirmRefresh = false"
  >
    <p>重新加载方舟。请先保存已打开应用中的修改。</p>
    <p v-if="refreshError" role="alert">{{ refreshError }}</p>
    <template #footer>
      <button
        class="button button-secondary"
        :disabled="refreshing"
        @click="confirmRefresh = false"
      >取消</button>
      <button
        class="button"
        :disabled="refreshing"
        @click="refreshSystem"
      >{{ refreshing ? '正在刷新…' : '刷新系统' }}</button>
    </template>
  </Modal>
</template>

<style scoped>
.desktop-file-drop,
.desktop-file-drop-error {
  position: absolute;
  z-index: 5;
  inset-inline: 16px;
  pointer-events: none;
  text-align: center;
}
.desktop-file-drop {
  display: grid;
  place-items: center;
  inset-block: 12px max(var(--dock-space, 0px), 16px);
  border: 2px dashed #fff9;
  border-radius: 18px;
  background: #0b253c38;
}
.desktop-file-drop span,
.desktop-file-drop-error {
  width: fit-content;
  max-width: calc(100% - 32px);
  margin-inline: auto;
  padding: 8px 14px;
  border-radius: 10px;
  background: #173448;
  color: white;
}
.desktop-file-drop-error {
  top: 12px;
}
</style>
