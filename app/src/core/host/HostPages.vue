<script setup lang="ts">
import ApplicationHeader from '@t-box/ui-kit/ApplicationHeader.vue'
import { computed } from 'vue'
import ApplicationCapabilitiesPage from '../../features/applications/ApplicationCapabilitiesPage.vue'
import PaymentHandoffPage from '../../features/billing/PaymentHandoffPage.vue'
import PricingPage from '../../features/billing/PricingPage.vue'
import RechargePage from '../../features/billing/RechargePage.vue'
import WalletPage from '../../features/billing/WalletPage.vue'
import MemoryPage from '../../features/chat/MemoryPage.vue'
import LoginGate from '../../features/identity/LoginGate.vue'
import ResourcesPage from '../../features/resources/ResourcesPage.vue'
import { getApplication } from '../applications'
import ShortcutsPage from '../native-runtime/ShortcutsPage.vue'
import { navigateTab, navigation } from '../navigation'
import { identity } from '../session'

const currentApplication = computed(() =>
  navigation.application
    ? getApplication(navigation.application.appId)
    : undefined,
)
const loginRequired = computed(() => !identity.user && !['devicePermissions', 'shortcuts', 'paymentHandoff', 'applications', 'application'].includes(navigation.screen))
const loginPrompt = computed(() => {
  const pages: Record<string, [string, string]> = {
    home: ['和方舟，聊聊日常', '聊想法、排日程、整理记录。登录后，对话可以在不同设备间接着聊。'],
    wallet: ['服务余额', '登录后查看余额与使用记录，管理自己的资源包。'],
    recharge: ['购买资源包', '登录后选择资源包，为自己的账号充值。'],
    resources: ['我的文件', '登录后查看和管理自己的文件，在不同设备间同步。'],
    memory: ['记忆管理', '登录后查看和管理方舟记住的个人信息。'],
    account: ['个人资料', '登录后修改头像、昵称，管理自己的账号。'],
  }
  const [title, description] = pages[navigation.screen] ?? [currentApplication.value?.name || '个人空间', '此功能需要登录账号。支持免登录的本地工具可以继续使用。']
  return { title, description }
})
</script>

<template>
  <section v-if="loginRequired" class="login-required">
    <ApplicationHeader
      :title="currentApplication?.name || '登录'"
      back-label="桌面"
      @back="navigateTab('applications')"
    />
    <LoginGate :title="loginPrompt.title" :description="loginPrompt.description" />
  </section>
  <ShortcutsPage v-if="navigation.screen === 'shortcuts'" />
  <PaymentHandoffPage v-if="navigation.screen === 'paymentHandoff'" :key="navigation.revision" />
  <ApplicationCapabilitiesPage
    v-if="
      identity.user && navigation.screen === 'capabilities' && navigation.capabilityAppId
    "
    :app-id="navigation.capabilityAppId"
  />
  <WalletPage v-if="identity.user && navigation.screen === 'wallet'" />
  <RechargePage v-if="identity.user && navigation.screen === 'recharge'" />
  <PricingPage v-if="identity.user && navigation.screen === 'pricing'" />
  <ResourcesPage v-if="identity.user && navigation.screen === 'resources'" :key="identity.user.id" />
  <MemoryPage v-if="identity.user && navigation.screen === 'memory'" :key="identity.user.id" />
</template>

<style scoped>
.login-required {
  width: 100%;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}
</style>
