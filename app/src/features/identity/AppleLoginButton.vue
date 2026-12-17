<script setup lang="ts">
import type { AccountSelection, UserSession } from '@t-box/shared'
import { Modal } from '@t-box/ui-kit'
import AccountChoices from '@t-box/ui-kit/AccountChoices.vue'
import { onMounted, onUnmounted, ref, watch } from 'vue'
import { request } from '../../core/network'
import { enterAccountSession, identity } from '../../core/session'
import { appleBusy, appleEnabled, appleLogin, refreshAppleLogin } from './appleLogin'
import { phoneLogin } from './phoneLogin'
import { pauseForDesktopLogin, startWechatLogin, suppressAutomaticWechatLogin, wechatLogin } from './wechatLogin'

defineProps<{ disabled?: boolean }>()
const error = ref('')
const selection = ref<AccountSelection>()
let paused = false
let pending: AbortController | undefined
onMounted(refreshAppleLogin)
onUnmounted(() => pending?.abort())
watch(() => identity.token, () => {
  pending?.abort()
  selection.value = undefined
})
function resumeWechat() {
  if (paused && wechatLogin.active && wechatLogin.phase === 'idle') {
    void startWechatLogin()
  }
  paused = false
}
function cancelChoice() {
  selection.value = undefined
  error.value = ''
  resumeWechat()
}
function enter(session: UserSession) {
  selection.value = undefined
  paused = false
  suppressAutomaticWechatLogin()
  phoneLogin.open = false
  enterAccountSession(session)
}
async function selectAccount() {
  if (!selection.value || appleBusy.value) {
    return
  }
  const controller = new AbortController()
  pending = controller
  appleBusy.value = true
  error.value = ''
  try {
    const { ticket, selectedUserId } = selection.value
    const { data } = await request<{ data: UserSession }>('/auth/apple/select', {
      method: 'POST',
      body: JSON.stringify({ ticket, userId: selectedUserId }),
      signal: controller.signal,
    })
    if (!controller.signal.aborted) {
      enter(data)
    }
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '账号选择失败，请重新登录'
  } finally {
    pending = undefined
    appleBusy.value = false
  }
}
async function login() {
  if (appleBusy.value) {
    return
  }
  const controller = new AbortController()
  pending = controller
  appleBusy.value = true
  error.value = ''
  paused = wechatLogin.active && wechatLogin.purpose === 'login'
  if (paused) {
    pauseForDesktopLogin()
  }
  try {
    const session = await appleLogin(controller.signal)
    if (session && !controller.signal.aborted) {
      if ('selection' in session) {
        selection.value = session.selection
      } else {
        enter(session)
      }
    }
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Apple 登录未完成，请重试'
  } finally {
    pending = undefined
    appleBusy.value = false
    if (!selection.value && !controller.signal.aborted) {
      resumeWechat()
    }
  }
}
</script>

<template>
  <button
    v-if="appleEnabled"
    type="button"
    aria-label="通过 Apple 登录"
    class="apple-sign-in"
    :disabled="disabled || appleBusy"
    :aria-busy="appleBusy"
    @click="login"
  >
    <img src="./apple-login.png" alt="通过 Apple 登录">
  </button>
  <p
    v-if="error && !selection"
    class="wechat-login-error"
    role="alert"
  >{{ error }}</p>
  <Modal
    :open="!!selection"
    title="选择登录账号"
    :busy="appleBusy"
    @close="cancelChoice"
  >
    <template v-if="selection">
      <AccountChoices
        v-model="selection.selectedUserId"
        legend="请选择要通过 Apple 登录的方舟账号"
        :accounts="selection.accounts"
        :disabled="appleBusy"
      />
      <p
        v-if="error"
        class="wechat-login-error"
        role="alert"
      >{{ error }}</p>
    </template>
    <template #footer>
      <button
        class="button button-secondary"
        :disabled="appleBusy"
        @click="cancelChoice"
      >取消</button>
      <button
        class="button button-primary"
        :disabled="appleBusy || !selection?.selectedUserId"
        @click="selectAccount"
      >确认进入</button>
    </template>
  </Modal>
</template>

<style scoped>
.apple-sign-in {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 48px;
  flex-shrink: 0;
  border: 0;
  border-radius: 10px;
  padding: 0;
  overflow: hidden;
  background: #000;
  cursor: pointer;
}
:global(.login-gate-card) .apple-sign-in {
  margin-bottom: 12px;
}
.apple-sign-in img {
  height: 48px;
  width: 320px;
  max-width: none;
  flex: none;
}
.apple-sign-in:focus-visible {
  outline: 2px solid #4185ea;
  outline-offset: 3px;
}
.apple-sign-in:disabled {
  opacity: 0.6;
  cursor: default;
}
</style>
