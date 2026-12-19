<script setup lang="ts">
import { AppIcon, UserAvatar } from '@t-box/ui-kit'
import { useTemplateRef, watch } from 'vue'
import ApplicationMenu from '../../../components/ApplicationMenu.vue'
import DesktopClock from '../../../features/applications/DesktopClock.vue'
import { showDefaultLogin } from '../../../features/identity/loginEntry'
import NotificationBell from '../../../features/notifications/NotificationBell.vue'
import { openPromotionShare } from '../../../features/promotions/share'
import { navigateTab, navigation, openDevicePermissions, openProfile } from '../../navigation'
import { hasDevicePermissionCenter } from '../../platform'
import { identity } from '../../session'
import TaskCenter from '../../tasks/TaskCenter.vue'
import { hasWindowBar, safeArea } from '../../viewport'
import InstallDesktop from '../../web-release/InstallDesktop.vue'

defineProps<{ activeId?: string, isWebHost: boolean, desktopShell: boolean }>()
const emit = defineEmits<{ overview: [], search: [], manage: [appId?: string] }>()
const topbar = useTemplateRef<HTMLElement>('topbar')
defineExpose({ topbar })
watch([topbar, safeArea], ([element], _, onCleanup) => {
  const root = document.documentElement
  const measure = () => {
    if (element) {
      root.style.setProperty('--tbox-topbar-bottom', `${Math.ceil(element.getBoundingClientRect().bottom)}px`)
    }
  }
  const observer = new ResizeObserver(measure)
  if (element) {
    observer.observe(element)
    measure()
  }
  onCleanup(() => {
    observer.disconnect()
    root.style.removeProperty('--tbox-topbar-bottom')
  })
}, { flush: 'post' })
</script>

<template>
  <header
    v-if="hasWindowBar || navigation.screen === 'applications'"
    ref="topbar"
    class="desktop-topbar"
    :class="{ 'desktop-topbar--menu': hasWindowBar }"
  >
    <div class="desktop-topbar__identity">
      <ApplicationMenu
        brand
        @overview="emit('overview')"
        @manage="emit('manage')"
      />
      <ApplicationMenu
        v-if="hasWindowBar && activeId"
        :app-id="activeId"
        @manage="emit('manage', $event)"
      />
    </div>
    <div class="desktop-topbar__actions">
      <DesktopClock v-if="hasWindowBar" compact />
      <button
        v-if="hasWindowBar && navigation.screen !== 'applications'"
        class="desktop-action"
        @click="navigateTab('applications')"
      >应用桌面</button>
      <InstallDesktop v-if="isWebHost && !desktopShell" />
      <button
        class="desktop-action"
        aria-label="全局搜索"
        title="全局搜索"
        @click="emit('search')"
      >
        <AppIcon name="search" :size="19" />
      </button>
      <TaskCenter v-if="identity.user" />
      <NotificationBell v-if="identity.user" />
      <button
        v-if="hasDevicePermissionCenter() && !identity.user"
        class="desktop-action"
        aria-label="设备权限"
        @click="openDevicePermissions"
      ><AppIcon name="lock" :size="19" /></button>
      <button
        v-if="isWebHost"
        class="desktop-action"
        aria-label="分享方舟"
        title="分享方舟"
        @click="openPromotionShare"
      ><AppIcon name="share" :size="19" /></button>
      <button
        class="desktop-account"
        :aria-label="identity.user ? '打开账号设置' : '登录'"
        @click="identity.user ? openProfile() : showDefaultLogin()"
      ><UserAvatar :src="identity.user?.avatarUrl" :size="28" /><span>{{ identity.user?.nickname || '登录' }}</span></button>
    </div>
  </header>
</template>
