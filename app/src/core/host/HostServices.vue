<script setup lang="ts">
import ReminderHost from '@t-box/device-reminders/ReminderHost.vue'
import LoginPage from '../../features/identity/LoginPage.vue'
import PhoneLogin from '../../features/identity/PhoneLogin.vue'
import NotificationCenter from '../../features/notifications/NotificationCenter.vue'
import NotificationToast from '../../features/notifications/NotificationToast.vue'
import PromotionShareDialog from '../../features/promotions/PromotionShareDialog.vue'
import InstalledApplicationHosts from '../app-runtime/InstalledApplicationHosts.vue'
import { identity } from '../session'
import WebReleaseDialog from '../web-release/WebReleaseDialog.vue'

defineProps<{ isWebHost: boolean, desktopShell: boolean }>()
const production = import.meta.env.PROD
</script>

<template>
  <WebReleaseDialog :enabled="production && isWebHost && !desktopShell" />
  <ReminderHost />
  <NotificationCenter v-if="identity.user" />
  <NotificationToast v-if="identity.user" />
  <LoginPage />
  <PhoneLogin />
  <PromotionShareDialog v-if="isWebHost" />
  <InstalledApplicationHosts />
</template>
