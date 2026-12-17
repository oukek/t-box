<script setup lang="ts">
import { AppIcon, BrandMark } from '@t-box/ui-kit'
import { computed, onMounted } from 'vue'
import { localApplications } from '../../core/app-runtime/localApplications'
import { navigateTab, openApplication } from '../../core/navigation'
import { appleEnabled } from './appleLogin'
import AppleLoginButton from './AppleLoginButton.vue'
import { phoneFirst } from './loginEntry'
import { phoneLogin, refreshPhoneLogin, showPhoneLogin } from './phoneLogin'
import { refreshWechatAvailability, wechatAvailability } from './wechatAvailability'
import { showWechatLogin, wechatLogin } from './wechatLogin'

defineProps<{ title: string, description: string }>()
const guestTools = computed(() => localApplications.releases.filter((release) => release.guestAccess === 'local').map((release) => release.manifest))
onMounted(() => Promise.all([refreshPhoneLogin(), refreshWechatAvailability()]))
</script>

<template>
  <div class="login-gate">
    <div class="login-gate-intro">
      <BrandMark class="identity-brand-mark" />
      <p class="login-gate-eyebrow">T方舟 · 你的日常空间</p>
      <h1>{{ title }}</h1>
      <p class="login-gate-description">{{ description }}</p>
      <div v-if="guestTools.length" class="login-gate-tools">
        <span>这些工具，可以直接用</span>
        <div>
          <button
            v-for="tool in guestTools"
            :key="tool.id"
            @click="openApplication({ appId: tool.id })"
          ><AppIcon :name="tool.icon" :size="17" />{{ tool.name }}</button>
          <button @click="navigateTab('applications')">全部应用<AppIcon name="right" :size="14" /></button>
        </div>
      </div>
    </div>
    <section class="login-gate-card" aria-label="登录入口">
      <span class="login-gate-account-icon" aria-hidden="true"><AppIcon name="user" :size="25" /></span>
      <h2>登录 T方舟</h2>
      <p>登录你的账号，<br>在不同设备上继续自己的日常。</p>
      <AppleLoginButton />
      <button
        v-if="(phoneFirst || !wechatAvailability.enabled) && phoneLogin.enabled"
        class="wechat-login-primary"
        @click="showPhoneLogin"
      >手机号登录<AppIcon name="right" :size="16" /></button>
      <button
        v-if="wechatAvailability.enabled"
        :class="phoneFirst && phoneLogin.enabled ? 'wechat-login-secondary' : 'wechat-login-primary'"
        :disabled="wechatLogin.busy"
        @click="showWechatLogin"
      ><AppIcon name="chat" :size="19" />微信登录<AppIcon name="right" :size="16" /></button>
      <button
        v-if="phoneLogin.enabled && !phoneFirst && wechatAvailability.enabled"
        class="wechat-login-secondary"
        @click="showPhoneLogin"
      >切换短信登录</button>
      <p v-if="!appleEnabled && wechatAvailability.checked && !wechatAvailability.enabled && !phoneLogin.enabled" class="auth-login-hint">暂时没有可用的登录方式，可先使用本地工具。</p>
      <span class="login-gate-note"><AppIcon name="lock" :size="13" />仅云端功能需要登录</span>
    </section>
  </div>
</template>
