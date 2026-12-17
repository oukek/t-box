<script setup lang="ts">
import { configureDesktopReminderDevice } from '@t-box/device-reminders/desktopDevice'
import DesktopShell from './core/desktop/components/DesktopShell.vue'
import SystemOverlayLayer from './core/desktop/overlays/SystemOverlayLayer.vue'
import HostPages from './core/host/HostPages.vue'
import HostServices from './core/host/HostServices.vue'
import { useHostLifecycle } from './core/host/useHostLifecycle'
import { desktopReminders } from './core/native-runtime/notifications'

if (window.__TBOX_DESKTOP_KEY__) {
  configureDesktopReminderDevice(desktopReminders)
}
useHostLifecycle()
</script>

<template>
  <SystemOverlayLayer>
    <DesktopShell>
      <HostPages />
      <template #services="{ isWebHost, desktopShell }">
        <HostServices :is-web-host="isWebHost" :desktop-shell="desktopShell" />
      </template>
    </DesktopShell>
  </SystemOverlayLayer>
</template>
