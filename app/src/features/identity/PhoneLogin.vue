<script setup lang="ts">
import type { AccountSelection, PhoneLoginResult, UserSession } from '@t-box/shared'
import { legalDocuments } from '@t-box/shared'
import { AppIcon, BrandMark, Modal } from '@t-box/ui-kit'
import AccountChoices from '@t-box/ui-kit/AccountChoices.vue'
import FormControl from '@t-box/ui-kit/FormControl.vue'
import PolicyLinks from '@t-box/ui-kit/PolicyLinks.vue'
import { computed, onUnmounted, ref, watch } from 'vue'
import { request } from '../../core/network'
import { enterAccountSession } from '../../core/session'
import { appleEnabled } from './appleLogin'
import LoginMethods from './LoginMethods.vue'
import { phoneLogin, refreshPhoneLogin } from './phoneLogin'
import { refreshWechatAvailability, wechatAvailability } from './wechatAvailability'
import { showWechatLogin, suppressAutomaticWechatLogin } from './wechatLogin'

const selection = ref<AccountSelection | null>(null)
const selectedUserId = ref('')
const phone = ref('')
const code = ref('')
const challenge = ref('')
const busy = ref(false)
const error = ref('')
const enabled = computed(() => phoneLogin.enabled)
const checking = ref(false)
const remaining = ref(0)
let timer: ReturnType<typeof setInterval> | undefined
const validPhone = computed(() => /^1[3-9]\d{9}$/.test(phone.value.trim()))
watch(phone, () => {
  challenge.value = ''
  code.value = ''
})
watch(() => phoneLogin.open, async (open) => {
  if (!open) {
    return
  }
  selection.value = null
  phone.value = ''
  code.value = ''
  challenge.value = ''
  error.value = ''
  await refreshAvailability()
})
async function refreshAvailability() {
  checking.value = true
  await Promise.all([refreshPhoneLogin(), refreshWechatAvailability()])
  checking.value = false
}
async function switchMethod(method: 'phone' | 'wechat') {
  if (method === 'wechat' && !busy.value) {
    phoneLogin.open = false
    await showWechatLogin()
  }
}
async function send() {
  if (busy.value || !enabled.value || !validPhone.value || remaining.value) {
    return
  }
  busy.value = true
  error.value = ''
  try {
    const { data } = await request<{ data: { id: string, retryAfter: number } }>('/auth/phone/send', { method: 'POST', body: JSON.stringify({ phone: phone.value.trim() }) })
    challenge.value = data.id
    remaining.value = data.retryAfter
    clearInterval(timer)
    timer = setInterval(() => {
      remaining.value = Math.max(0, remaining.value - 1)
      if (!remaining.value) {
        clearInterval(timer)
      }
    }, 1000)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '验证码发送失败'
  } finally {
    busy.value = false
  }
}
async function submit() {
  if (busy.value || !enabled.value || !validPhone.value || !/^\d{6}$/.test(code.value)) {
    return
  }
  busy.value = true
  error.value = ''
  try {
    const { data } = await request<{ data: PhoneLoginResult }>('/auth/phone/login', { method: 'POST', body: JSON.stringify({ phone: phone.value.trim(), code: code.value, id: challenge.value }) })
    if ('selection' in data) {
      selection.value = data.selection
      selectedUserId.value = data.selection.selectedUserId
    } else {
      suppressAutomaticWechatLogin()
      enterAccountSession(data)
      phoneLogin.open = false
    }
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '登录失败，请重新获取验证码'
  } finally {
    busy.value = false
  }
}
async function chooseAccount() {
  if (!selection.value || busy.value) {
    return
  }
  busy.value = true
  error.value = ''
  try {
    const { data } = await request<{ data: UserSession }>('/auth/phone/select', { method: 'POST', body: JSON.stringify({ ticket: selection.value.ticket, userId: selectedUserId.value }) })
    suppressAutomaticWechatLogin()
    enterAccountSession(data)
    phoneLogin.open = false
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '账号选择失败，请重新登录'
  } finally {
    busy.value = false
  }
}
onUnmounted(() => clearInterval(timer))
</script>

<template>
  <Modal
    class="auth-login-dialog"
    :open="phoneLogin.open"
    :title="selection ? '选择登录账号' : '登录方舟'"
    :busy="busy"
    @close="phoneLogin.open = false"
  >
    <div class="auth-login-content">
      <div v-if="!selection" class="wechat-login-brand"><BrandMark class="identity-brand-mark" /><span>T方舟<small>日常，一处安放</small></span></div>
      <LoginMethods
        v-if="phoneLogin.open && !selection"
        current="phone"
        :disabled="busy || checking"
        @change="switchMethod"
      />
      <div v-if="selection" class="phone-login-fields">
        <p class="auth-login-hint">该手机号关联多个账号，数据各自独立。已选中上次使用的账号，请确认进入。</p>
        <AccountChoices
          v-model="selectedUserId"
          :accounts="selection.accounts"
          :disabled="busy"
        />
        <button
          class="wechat-login-primary"
          :disabled="busy || !selectedUserId"
          @click="chooseAccount"
        >确认进入<AppIcon name="right" :size="16" /></button>
      </div>
      <div
        v-else-if="checking"
        class="auth-login-empty"
        role="status"
      ><span class="wechat-login-spinner" /><p>正在准备登录方式…</p></div>
      <form
        v-else-if="enabled"
        class="phone-login-fields"
        @submit.prevent="submit"
      >
        <label class="auth-login-label">手机号
          <div class="phone-number-control"><span>+86</span><FormControl
            v-model="phone"
            flat
            type="tel"
            inputmode="tel"
            autocomplete="tel-national"
            maxlength="11"
            :disabled="busy"
            placeholder="请输入手机号"
            required
          /></div>
        </label>
        <label class="auth-login-label">验证码
          <div class="phone-code-control"><FormControl
            v-model="code"
            inputmode="numeric"
            autocomplete="one-time-code"
            maxlength="6"
            pattern="[0-9]{6}"
            :disabled="busy"
            placeholder="6 位验证码"
            required
          /><button
            type="button"
            :disabled="busy || !validPhone || remaining > 0"
            @click="send"
          >{{ remaining ? `${remaining} 秒后重发` : '获取验证码' }}</button></div>
        </label>
        <p class="auth-login-hint">无需注册，未注册的手机号验证后自动创建账号。</p>
        <button
          type="submit"
          class="wechat-login-primary"
          :disabled="busy || !validPhone || !/^\d{6}$/.test(code)"
        >{{ busy ? '正在处理…' : '登录 / 注册' }}<AppIcon name="right" :size="16" /></button>
        <p v-if="wechatAvailability.enabled" class="auth-login-help">已有微信账号？可先用微信登录，再绑定手机号，继续使用原账号数据。</p>
      </form>
      <div v-else-if="wechatAvailability.enabled || !appleEnabled" class="auth-login-empty">
        <template v-if="wechatAvailability.enabled"><p>使用微信登录，继续你的日常。</p><button class="wechat-login-primary" @click="switchMethod('wechat')"><AppIcon name="chat" :size="18" />微信登录</button></template>
        <template v-else><AppIcon name="lock" :size="25" /><strong>暂时没有可用的登录方式</strong><p>你仍可以使用桌面上的本地工具。</p><button class="wechat-login-secondary" @click="refreshAvailability">重新检查</button></template>
      </div>
      <p
        v-if="error"
        class="wechat-login-error"
        role="alert"
      ><AppIcon name="info" :size="16" />{{ error }}</p>
      <PolicyLinks
        v-if="appleEnabled || enabled || wechatAvailability.enabled || selection"
        :documents="legalDocuments"
      />
      <div class="wechat-login-footer"><button :disabled="busy" @click="phoneLogin.open = false">暂不登录</button></div>
    </div>
  </Modal>
</template>
