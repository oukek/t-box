<script setup lang="ts">
import type { AppWindow } from '../windows/windowWorkspace'
import { SystemBars, SystemBarsStyle } from '@capacitor/core'
import { applicationShortcut } from '@t-box/app-contracts'
import { defineAsyncComponent, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import AssistantHost from '../../../features/assistant/AssistantHost.vue'
import { localApplications } from '../../app-runtime/localApplications'
import { commandsFor } from '../../commands/registry'
import { online } from '../../connectivity'
import DevelopmentFallbackNotice from '../../native-runtime/DevelopmentFallbackNotice.vue'
import { applicationSettingsOpen, navigation } from '../../navigation'
import { isNativeIos } from '../../platform'
import { identity } from '../../session'
import ApplicationSettings from '../../settings/ApplicationSettings.vue'
import { defaultStatusColor, needsLightContent, windowStatusColors } from '../../statusBar'
import { hasWindowBar } from '../../viewport'
import ApplicationManager from '../management/ApplicationManager.vue'
import { bridge } from '../quick/panel'
import { useDesktopWindows } from '../windows/useDesktopWindows'
import CompactWindowSwitcher from './CompactWindowSwitcher.vue'
import DesktopDock from './DesktopDock.vue'
import DesktopTopbar from './DesktopTopbar.vue'
import DesktopWorkspace from './DesktopWorkspace.vue'
import GlobalSearch from './GlobalSearch.vue'
import { useDesktopAssistant } from './useDesktopAssistant'
import WindowOverview from './WindowOverview.vue'
import WindowStack from './WindowStack.vue'

const QuickCenter = import.meta.env.MODE === 'desktop' && bridge ? defineAsyncComponent(() => import('../quick/QuickCenter.vue')) : null
const topbar = useTemplateRef<InstanceType<typeof DesktopTopbar>>('topbar')
const desktopShell = !!window.__TBOX_DESKTOP_KEY__
const isWebHost = !window.Capacitor?.isNativePlatform?.()
const { assistantDock, assistantDockStyle, assistantFullscreen, assistantAvailable } = useDesktopAssistant(isWebHost, desktopShell)
const { windows, localWindows, spaces, currentSpace, createSpace, switchSpace, moveToSpace, removeSpace, activeId, activeKey, onDesktop, visibleWindows, activateWindow, activateFromStack, openPinnedApplication, minimizeWindow, closeWindow, toggleDesktop } = useDesktopWindows()
const workspace = useTemplateRef<InstanceType<typeof DesktopWorkspace>>('workspace')
const compactSwitcher = useTemplateRef<InstanceType<typeof CompactWindowSwitcher>>('compactSwitcher')
const search = useTemplateRef<InstanceType<typeof GlobalSearch>>('search')
const overview = ref(false)
function addSpace(item?: AppWindow) {
  const id = createSpace()
  if (item) {
    moveToSpace(item, id)
  } else {
    switchSpace(id)
  }
}
const management = ref<{ appId?: string }>()
watch([() => identity.user?.id, () => identity.token], () => {
  applicationSettingsOpen.value = false
  management.value = undefined
  overview.value = false
}, { flush: 'sync' })
const animationAnchor = () => compactSwitcher.value?.bounds()

function showSearch() {
  search.value?.show()
}
function shortcut(event: KeyboardEvent) {
  const key = applicationShortcut(event)
  if (!key || document.querySelector('dialog[open]')) {
    return
  }
  if (key === 'Mod+K') {
    event.preventDefault()
    showSearch()
  } else if (commandsFor(navigation.windowKey).find((row) => row.shortcut === key)?.execute()) {
    event.preventDefault()
  }
}
onMounted(() => {
  window.addEventListener('keydown', shortcut)
  window.addEventListener('tbox:global-search', showSearch)
})
onUnmounted(() => {
  window.removeEventListener('keydown', shortcut)
  window.removeEventListener('tbox:global-search', showSearch)
})

function suppressNativeDesktopMenu(event: MouseEvent) {
  if (desktopShell && onDesktop.value && event.target instanceof Element &&
    !event.target.closest('input, textarea, [contenteditable]:not([contenteditable=false])')) {
    event.preventDefault()
  }
}

if (isNativeIos()) {
  watch(() => {
    if (assistantFullscreen.value) {
      return false
    }
    if (activeKey.value) {
      return needsLightContent(windowStatusColors.get(activeKey.value) || defaultStatusColor)
    }
    return navigation.screen === 'applications'
  }, (lightContent) => {
    void SystemBars.setStyle({ style: lightContent ? SystemBarsStyle.Dark : SystemBarsStyle.Light }).catch(() => {})
  }, { immediate: true })
}
</script>

<template>
  <QuickCenter
    v-if="QuickCenter"
    :topbar="topbar?.topbar"
    :windows="windows"
    :launch="openPinnedApplication"
  />
  <DevelopmentFallbackNotice v-if="navigation.screen === 'applications' && !assistantFullscreen" />
  <aside
    v-if="localApplications.error && !assistantFullscreen"
    class="offline-banner"
    role="alert"
  >{{ localApplications.error }}</aside>
  <aside
    v-if="!online && !assistantFullscreen"
    class="offline-banner"
    role="status"
  >当前离线，本地计算可继续使用。{{ isNativeIos() ? '云端数据需要联网。' : '云端数据、AI 和支付需要联网。' }}</aside>
  <div
    class="super-app"
    :style="assistantDockStyle"
    :class="{ 'super-app--detail': navigation.screen !== 'applications', 'super-app--menubar': hasWindowBar, 'super-app--assistant-docked': !!assistantDock, 'super-app--dock': hasWindowBar && onDesktop }"
    :inert="assistantFullscreen || undefined"
    @contextmenu="suppressNativeDesktopMenu"
  >
    <a
      class="skip-link"
      href="#workspace"
      @click.prevent="workspace?.focus()"
    >跳到主要内容</a>
    <DesktopTopbar
      ref="topbar"
      :active-id="activeId"
      :is-web-host="isWebHost"
      :desktop-shell="desktopShell"
      @overview="overview = true"
      @search="search?.show()"
      @manage="management = { appId: $event }"
    />
    <DesktopWorkspace
      ref="workspace"
      :on-desktop="onDesktop"
      :has-active-window="!!activeId"
    >
      <slot />
      <WindowStack
        :windows="windows"
        :active-key="activeKey"
        :visible-windows="visibleWindows"
        :blocked="assistantFullscreen"
        :animation-anchor="animationAnchor"
        @activate="activateFromStack"
        @minimize="minimizeWindow"
        @close="closeWindow"
      />
    </DesktopWorkspace>
    <DesktopDock
      v-if="hasWindowBar && onDesktop"
      :windows="localWindows"
      :current-space="currentSpace"
      :active-key="activeKey"
      @overview="overview = true"
      @launch="openPinnedApplication"
      @resume="activateWindow"
      @close="closeWindow"
      @desktop="toggleDesktop"
    />
    <CompactWindowSwitcher
      v-else-if="(windows.length || spaces.length > 1) && onDesktop"
      ref="compactSwitcher"
      :windows="localWindows"
      :current-space="currentSpace"
      :active-key="activeKey"
      @overview="overview = true"
      @resume="activateWindow"
      @close="closeWindow"
      @desktop="toggleDesktop"
    />
    <slot name="services" v-bind="{ isWebHost, desktopShell }" />
  </div>
  <WindowOverview
    v-if="overview"
    :windows="windows"
    :spaces="spaces"
    :current="currentSpace"
    :active-key="activeKey"
    @dismiss="overview = false"
    @resume="activateWindow"
    @create="addSpace"
    @move="moveToSpace"
    @select="switchSpace"
    @remove="removeSpace"
  />
  <ApplicationSettings
    v-if="applicationSettingsOpen"
    :windows="windows"
    :active-key="activeKey"
    @activate="activateWindow"
    @close="applicationSettingsOpen = false"
  />
  <ApplicationManager
    v-if="management"
    :initial-id="management.appId"
    :windows="windows"
    :active-key="activeKey"
    @dismiss="management = undefined"
    @resume="activateWindow"
    @close-window="closeWindow"
  />
  <GlobalSearch ref="search" />
  <AssistantHost
    v-if="assistantAvailable"
    @fullscreen="assistantFullscreen = $event"
    @dock="assistantDock = $event"
  />
</template>
