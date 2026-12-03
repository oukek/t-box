<script setup lang="ts">
import type { AccountSelection, PhoneLoginResult, UserSession } from '@t-box/shared'
import { Modal } from '@t-box/ui-kit'
import AccountChoices from '@t-box/ui-kit/AccountChoices.vue'
import FormControl from '@t-box/ui-kit/FormControl.vue'
import { computed, onUnmounted, ref, watch } from 'vue'
import { request } from '../../core/network'
import { enterAccountSession } from '../../core/session'
import { phoneLogin } from './phoneLogin'
import { showWechatLogin, suppressAutomaticWechatLogin } from './wechatLogin'

const selection = ref<AccountSelection | null>(null)
const selectedUserId = ref('')
const phone = ref('')
const code = ref('')
const challenge = ref('')
const busy = ref(false)
const error = ref('')
const enabled = ref(false)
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
  enabled.value = false
  try {
    enabled.value = (await request<{ data: { enabled: boolean } }>('/auth/phone/configuration')).data.enabled
    if (!enabled.value) {
      error.value = '手机号登录暂未开放，请稍后再试或使用微信登录'
    }
  } catch {
    error.value = '无法读取登录服务，请关闭后重试'
  }
})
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
  if (busy.value || !validPhone.value || !/^\d{6}$/.test(code.value)) {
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
    :open="phoneLogin.open"
    title="手机号登录"
    :busy="busy"
    @close="phoneLogin.open = false"
  >
    <div v-if="selection" class="phone-login-fields">
      <p class="muted">该手机号关联多个账号，数据各自独立。已默认选中上次使用的账号，请确认进入。</p>
      <AccountChoices
        v-model="selectedUserId"
        :accounts="selection.accounts"
        :disabled="busy"
      />
      <p
        v-if="error"
        class="form-error"
        role="alert"
      >{{ error }}</p>
    </div>
    <form
      v-else
      id="phone-login-form"
      class="phone-login-fields"
      @submit.prevent="submit"
    >
      <label>手机号（+86）<FormControl
        v-model="phone"
        type="tel"
        inputmode="tel"
        autocomplete="tel-national"
        maxlength="11"
        :disabled="busy"
        placeholder="中国大陆手机号"
        required
      /></label>
      <label>短信验证码<FormControl
        v-model="code"
        inputmode="numeric"
        autocomplete="one-time-code"
        maxlength="6"
        :disabled="busy"
        required
      /></label>
      <button
        type="button"
        class="button button-secondary"
        :disabled="busy || !enabled || !validPhone || remaining > 0"
        @click="send"
      >{{ remaining ? `${remaining} 秒后重发` : '获取验证码' }}</button>
      <button
        type="button"
        class="wechat-login-secondary"
        :disabled="busy"
        @click="phoneLogin.open = false; showWechatLogin()"
      >切换微信登录</button>
      <p class="muted">无需单独注册，未注册手机号首次登录即自动注册。已有微信账号？请先微信登录，再到账号设置绑定手机号，以保留原来的数据。</p>
      <p
        v-if="error"
        class="form-error"
        role="alert"
      >{{ error }}</p>
    </form>
    <template #footer><button
      class="button button-secondary"
      :disabled="busy"
      @click="phoneLogin.open = false"
    >取消</button><button
      v-if="selection"
      class="button button-primary"
      :disabled="busy || !selectedUserId"
      @click="chooseAccount"
    >确认进入</button><button
      v-else
      class="button button-primary"
      form="phone-login-form"
      :disabled="busy || !validPhone || !/^\d{6}$/.test(code)"
    >{{ busy ? '正在处理…' : '登录' }}</button></template>
  </Modal>
</template>

<style scoped>
.phone-login-fields,
.phone-login-fields label {
  display: grid;
  gap: 8px;
}
.phone-login-fields {
  gap: 16px;
}
</style>
