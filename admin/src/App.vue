<script setup lang="ts">
import type { Component } from 'vue'
import type { AdminPage } from './core/navigation'
import { hostBrand } from '@t-box/app-contracts'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import AdminButton from './components/AdminButton.vue'
import AdminDialog from './components/AdminDialog.vue'
import AdminIcon from './components/AdminIcon.vue'
import AdminInput from './components/AdminInput.vue'
import AdminNavigation from './components/AdminNavigation.vue'
import { errorMessage } from './core/api'
import { navigationGroups } from './core/navigation'
import { administrator, login, logout, restoreSession } from './core/session'
import ApplicationsPage from './features/ApplicationsPage.vue'
import BillingPage from './features/BillingPage.vue'
import ConfigurationPage from './features/ConfigurationPage.vue'
import HolidaysPage from './features/HolidaysPage.vue'
import LedgerCategoriesPage from './features/LedgerCategoriesPage.vue'
import ModelsPage from './features/ModelsPage.vue'
import OperationsPage from './features/OperationsPage.vue'
import OperationsRecords from './features/OperationsRecords.vue'
import PaymentsPage from './features/PaymentsPage.vue'
import PhoneLoginPage from './features/PhoneLoginPage.vue'
import PromotionsPage from './features/PromotionsPage.vue'
import ProvidersPage from './features/ProvidersPage.vue'
import ResourcePackagesPage from './features/ResourcePackagesPage.vue'
import ReviewAccountsPage from './features/ReviewAccountsPage.vue'
import SupportPage from './features/SupportPage.vue'
import SystemReleasesPage from './features/SystemReleasesPage.vue'
import UsersPage from './features/UsersPage.vue'
import WechatLoginPage from './features/WechatLoginPage.vue'
import WorkflowPage from './features/WorkflowPage.vue'

const pages = {
  'ai-logs': { title: 'AI 任务日志', symbol: 'model', component: OperationsRecords },
  'operations': {
    title: '任务与运行记录',
    symbol: 'connection',
    component: OperationsPage,
  },
  'configuration': {
    title: '配置中心',
    symbol: 'model',
    component: ConfigurationPage,
  },
  'workflow': { title: '分析流程', symbol: 'chat', component: WorkflowPage },
  'ledger-categories': {
    title: '记账分类',
    symbol: 'grid',
    component: LedgerCategoriesPage,
  },
  'holidays': { title: '节假日', symbol: 'grid', component: HolidaysPage },
  'applications': {
    title: '应用发布',
    symbol: 'grid',
    component: ApplicationsPage,
  },
  'system-releases': { title: '系统发布', symbol: 'grid', component: SystemReleasesPage },
  'providers': {
    title: '服务商',
    symbol: 'connection',
    component: ProvidersPage,
  },
  'models': { title: '模型', symbol: 'model', component: ModelsPage },
  'billing': { title: '用户与额度', symbol: 'users', component: BillingPage },
  'promotions': {
    title: '推广渠道',
    symbol: 'connection',
    component: PromotionsPage,
  },
  'packages': {
    title: '资源包与费率',
    symbol: 'model',
    component: ResourcePackagesPage,
  },
  'payments': { title: '支付订单', symbol: 'model', component: PaymentsPage },
  'review-accounts': { title: '审核测试账号', symbol: 'users', component: ReviewAccountsPage },
  'phone-login': { title: '短信登录', symbol: 'users', component: PhoneLoginPage },
  'wechat-login': {
    title: '微信登录',
    symbol: 'users',
    component: WechatLoginPage,
  },
  'users': { title: '管理员', symbol: 'users', component: UsersPage },
  'support': { title: '客服配置', symbol: 'chat', component: SupportPage },
} satisfies Record<AdminPage, { title: string, symbol: string, component: Component }>
type Page = AdminPage
const mobileNavOpen = ref(false)
const page = ref<Page>('providers')
const username = ref('')
const password = ref('')
const error = ref('')
const busy = ref(false)
const loading = ref(true)
const logoutOpen = ref(false)
const current = computed(() => pages[page.value])
const currentGroup = computed(() =>
  navigationGroups.find((g) => g.pages.some((p) => p === page.value)),
)
const logUser = ref('')
function readHash() {
  const [value = '', query] = location.hash.slice(2).split('?')
  logUser.value = value === 'ai-logs' ? new URLSearchParams(query).get('userId') || '' : ''
  page.value = Object.hasOwn(pages, value) ? (value as Page) : 'providers'
  mobileNavOpen.value = false
}
function navigate(value: Page) {
  mobileNavOpen.value = false
  location.hash = `/${value}`
  page.value = value
}
function expired() {
  mobileNavOpen.value = false
  administrator.value = null
  error.value = '登录已失效，请重新登录'
}
async function signIn() {
  busy.value = true
  error.value = ''
  try {
    await login(username.value, password.value)
    password.value = ''
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    busy.value = false
  }
}
async function signOut() {
  busy.value = true
  error.value = ''
  try {
    await logout()
    mobileNavOpen.value = false
    logoutOpen.value = false
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    busy.value = false
  }
}
function closeMobileOnDesktop() {
  if (window.innerWidth > 760) {
    mobileNavOpen.value = false
  }
}
onMounted(async () => {
  window.addEventListener('resize', closeMobileOnDesktop)
  readHash()
  window.addEventListener('hashchange', readHash)
  window.addEventListener('admin-session-expired', expired)
  try {
    await restoreSession()
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    loading.value = false
  }
})
onBeforeUnmount(() => {
  window.removeEventListener('resize', closeMobileOnDesktop)
  window.removeEventListener('hashchange', readHash)
  window.removeEventListener('admin-session-expired', expired)
})
function openLogout() {
  logoutOpen.value = true
  error.value = ''
}
</script>

<template>
  <div v-if="loading" class="loading-screen">正在读取管理会话…</div>
  <main v-else-if="!administrator" class="login-layout">
    <section class="login-intro">
      <a
        class="brand"
        href="#/"
      ><span class="brand-icon"><AdminIcon name="grid" :size="21" /></span>T方舟 <small>管理工作台</small></a>
      <div>
        <p class="eyebrow">应用的能力，从这里连接</p>
        <h1>每个模型，<br><span>各就其位。</span></h1>
        <p>连接服务商，配置模型。<br>为 T方舟 的日常对话准备合适的能力。</p>
      </div>
      <span class="login-footer">{{ hostBrand.englishName }} / 管理工作台</span>
    </section>
    <section class="login-panel">
      <p class="eyebrow">ADMINISTRATOR</p>
      <h2>登录工作台</h2>
      <p class="muted">使用独立的后台管理员账号继续。</p>
      <p
        v-if="error"
        class="alert"
        role="alert"
      >
        {{ error }}
      </p>
      <form @submit.prevent="signIn">
        <fieldset :disabled="busy">
          <label>账号<AdminInput
            v-model="username"
            autocomplete="username"
            required
            maxlength="64"
            autofocus
          /></label><label>密码<AdminInput
            v-model="password"
            type="password"
            autocomplete="current-password"
            required
            maxlength="128"
          /></label><AdminButton type="submit" class="primary login-button">
            {{ busy ? '正在登录…' : '登录 →' }}
          </AdminButton>
        </fieldset>
      </form>
      <p class="login-help">
        首次使用？在项目目录执行
        <code>pnpm admin:init</code>，从本地凭据文件获取初始账号。
      </p>
    </section>
  </main>
  <div v-else class="admin-layout">
    <aside class="sidebar">
      <a
        class="brand"
        href="#/providers"
      ><span class="brand-icon"><AdminIcon name="grid" :size="21" /></span><span>T方舟<small>管理工作台</small></span></a><span class="nav-caption">工作空间</span>
      <AdminNavigation
        :current="page"
        :pages="pages"
        @navigate="navigate"
      />
      <div class="sidebar-note">
        <span class="sidebar-note-title">{{ hostBrand.englishName }} · 管理工作台</span>
        <p>管理连接，配置应用能力。</p>
      </div>
    </aside>
    <div class="admin-main">
      <header class="topbar">
        <div class="topbar-location">
          <AdminButton
            class="mobile-nav-toggle icon-button"
            aria-label="打开后台导航"
            aria-haspopup="dialog"
            aria-controls="admin-mobile-navigation"
            :aria-expanded="mobileNavOpen"
            @click="mobileNavOpen = true"
          ><AdminIcon name="menu" :size="19" /></AdminButton><span class="breadcrumb"><span class="breadcrumb-group">{{ currentGroup?.title }}<span class="slash">/</span></span><span>{{ current.title }}</span></span>
        </div>
        <div>
          <span class="avatar" aria-hidden="true">{{
            administrator.username[0]?.toUpperCase()
          }}</span><span class="topbar-username">{{ administrator.username }}</span><AdminButton
            class="icon-button"
            aria-label="退出登录"
            :disabled="busy"
            @click="openLogout"
          >
            <AdminIcon name="logout" :size="17" />
          </AdminButton>
        </div>
      </header>
      <main class="page-content">
        <p
          v-if="error"
          class="alert"
          role="alert"
        >
          {{ error }}
        </p>
        <component
          :is="current.component"
          :key="page + logUser"
          v-bind="page === 'ai-logs' ? { logsOnly: true, userId: logUser } : {}"
        />
      </main>
    </div>
    <AdminDialog
      id="admin-mobile-navigation"
      class="admin-navigation-dialog"
      :open="mobileNavOpen"
      title="后台导航"
      @close="mobileNavOpen = false"
    ><AdminNavigation
      :current="page"
      :pages="pages"
      @navigate="navigate"
    /></AdminDialog>
    <AdminDialog
      :open="logoutOpen"
      title="退出工作台？"
      description="退出后需要重新登录，已保存的配置不会受影响。"
      :busy="busy"
      compact
      @close="logoutOpen = false"
    >
      <p
        v-if="error"
        class="alert"
        role="alert"
      >
        {{ error }}
      </p>
      <template #footer>
        <AdminButton
          :disabled="busy"
          @click="logoutOpen = false"
        >取消</AdminButton><AdminButton
          class="primary"
          :disabled="busy"
          @click="signOut"
        >
          {{ busy ? '正在退出…' : '退出登录' }}
        </AdminButton>
      </template>
    </AdminDialog>
  </div>
</template>
