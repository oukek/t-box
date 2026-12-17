<script setup lang="ts">
import { AppIcon } from '@t-box/ui-kit'
import AppleLoginButton from './AppleLoginButton.vue'
import { phoneLogin } from './phoneLogin'
import { wechatAvailability } from './wechatAvailability'

defineProps<{ current: 'phone' | 'wechat', disabled?: boolean }>()
defineEmits<{ change: [method: 'phone' | 'wechat'] }>()
</script>

<template>
  <AppleLoginButton :disabled="disabled" />
  <nav
    v-if="phoneLogin.enabled && wechatAvailability.enabled"
    class="login-methods"
    aria-label="选择登录方式"
  >
    <button
      type="button"
      :aria-pressed="current === 'phone'"
      :disabled="disabled"
      @click="$emit('change', 'phone')"
    >手机号登录</button>
    <button
      type="button"
      :aria-pressed="current === 'wechat'"
      :disabled="disabled"
      @click="$emit('change', 'wechat')"
    ><AppIcon name="chat" :size="17" />微信登录</button>
  </nav>
</template>
