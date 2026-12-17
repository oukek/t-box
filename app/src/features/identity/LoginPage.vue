<script setup lang="ts">
import type { UserSession } from '@t-box/shared'
import { legalDocuments } from '@t-box/shared'
import { AppIcon, BrandMark, Modal, UserAvatar } from '@t-box/ui-kit'
import AccountChoices from '@t-box/ui-kit/AccountChoices.vue'
import PolicyLinks from '@t-box/ui-kit/PolicyLinks.vue'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { enterAccountSession } from '../../core/session'
import DesktopQuickLogin from './DesktopQuickLogin.vue'
import LoginMethods from './LoginMethods.vue'
import { refreshPhoneLogin, showPhoneLogin } from './phoneLogin'
import { refreshWechatAvailability } from './wechatAvailability'
import { authorizeWechatProfile, closeWechatLogin, confirmWechatLogin, copyWechatLink, inWechat, pauseForDesktopLogin, retryWechatLogin, startWechatLogin, stopWechatUpdates, wechatLogin } from './wechatLogin'

watch(() => wechatLogin.active, (active) => {
  if (active) {
    void Promise.all([refreshPhoneLogin(), refreshWechatAvailability()])
  }
}, { immediate: true })
const selectedUserId = ref('')
watch(() => wechatLogin.result?.accountChoice, (choice, previous) => {
  if (choice && (!previous || !choice.accounts.some((a) => a.id === selectedUserId.value))) {
    selectedUserId.value = choice.selectedUserId
  }
})
const desktopBusy = ref(false)
const macAvailable = ref(false)
function useOtherAccount() {
  macAvailable.value = false
  void startWechatLogin()
}
const title = computed(() => wechatLogin.phase === 'accounts' ? '选择登录账号' : wechatLogin.purpose === 'bind' ? '绑定微信' : wechatLogin.phase === 'profile' ? '确认微信登录' : wechatLogin.phase === 'confirm' ? '确认登录设备' : wechatLogin.phase === 'done' ? '登录已确认' : wechatLogin.purpose === 'payment' ? '核对微信身份' : '登录方舟')
function desktopLogin(session: UserSession) {
  closeWechatLogin()
  enterAccountSession(session)
}
onBeforeUnmount(stopWechatUpdates)
</script>

<template>
  <Modal
    class="auth-login-dialog"
    :open="wechatLogin.active"
    :title="title"
    :busy="desktopBusy"
    @close="closeWechatLogin"
  >
    <div class="wechat-login-content">
      <template v-if="wechatLogin.phase === 'accounts' && wechatLogin.result?.accountChoice">
        <p class="wechat-login-description">已默认选中上次使用的账号，请确认进入。各账号的数据保持独立。</p>
        <AccountChoices
          v-model="selectedUserId"
          :accounts="wechatLogin.result.accountChoice.accounts"
          :disabled="wechatLogin.busy"
        />
        <button
          class="wechat-login-primary"
          :disabled="wechatLogin.busy || !selectedUserId"
          @click="confirmWechatLogin(true, selectedUserId)"
        >确认进入</button>
      </template>
      <div v-if="wechatLogin.phase === 'confirm' && wechatLogin.result?.bindingChanges">
        <p
          v-for="change in wechatLogin.result.bindingChanges"
          :key="change"
          class="wechat-login-description"
        >{{ change }}</p>
        <p class="wechat-login-description">仅在两个账号都属于你时确认。此操作不合并任何业务数据。</p>
      </div>
      <p v-if="wechatLogin.purpose === 'bind' || wechatLogin.result?.binding" class="wechat-login-description">微信可关联多个独立账号。确认后可以选择或切换账号，双方的数据、余额、昵称和头像保持独立。</p>
      <div class="wechat-login-brand"><BrandMark class="identity-brand-mark" /><span>T方舟<small>日常，一处安放</small></span></div>
      <LoginMethods
        v-if="wechatLogin.active && wechatLogin.purpose === 'login' && ['idle', 'loading', 'qr', 'error', 'expired'].includes(wechatLogin.phase)"
        current="wechat"
        :disabled="desktopBusy"
        @change="(method) => method === 'phone' && showPhoneLogin()"
      />
      <DesktopQuickLogin
        v-if="wechatLogin.active && wechatLogin.purpose === 'login' && ['idle', 'loading', 'qr', 'error', 'expired'].includes(wechatLogin.phase) && wechatLogin.result?.status !== 'scanned'"
        :disabled="wechatLogin.busy || desktopBusy"
        @login="desktopLogin"
        @busy="desktopBusy = $event"
        @start="pauseForDesktopLogin"
        @available="macAvailable = $event"
        @other="useOtherAccount"
      />
      <div v-show="!macAvailable" class="wechat-login-method">
        <template v-if="wechatLogin.phase === 'profile'">
          <div class="wechat-profile-request">
            <span class="wechat-profile-icon"><AppIcon name="user" :size="23" /><i><AppIcon name="check" :size="11" /></i></span>
            <div><strong>微信身份已识别</strong><span>首次登录需要授权昵称和头像。</span></div>
          </div>
          <p class="wechat-login-description">以后用同一微信登录，会直接使用已保存的账号资料。</p>
          <button
            class="wechat-login-primary"
            :disabled="wechatLogin.busy || desktopBusy"
            @click="authorizeWechatProfile"
          >{{ wechatLogin.busy ? '正在前往微信…' : '授权昵称和头像，继续登录' }}<AppIcon name="right" :size="16" /></button>
        </template>
        <template v-else-if="wechatLogin.phase === 'qr'">
          <div class="wechat-login-qr">
            <div class="qr-image-frame">
              <img
                :src="wechatLogin.qr"
                width="224"
                height="224"
                alt="微信登录二维码，请用微信扫一扫"
              >
              <div
                v-if="wechatLogin.result?.status === 'scanned'"
                class="qr-status-cover"
                role="status"
              ><AppIcon name="check" :size="32" /><strong>已扫码</strong><span>请在手机上确认登录</span></div>
            </div>
            <p role="status">{{ wechatLogin.result?.status === 'scanned' ? '等待手机确认' : '打开微信，扫一扫登录' }}</p>
            <span class="wechat-qr-caption">二维码 5 分钟内有效<button @click="startWechatLogin"><AppIcon name="refresh" :size="12" />刷新</button></span>
          </div>
          <button class="wechat-login-secondary" @click="copyWechatLink"><AppIcon name="link" :size="15" />{{ wechatLogin.copied ? '登录链接已复制' : '在本机微信登录？复制链接' }}</button>
        </template>
        <template v-else-if="wechatLogin.phase === 'confirm' && wechatLogin.result?.user">
          <div class="wechat-login-profile"><UserAvatar :src="wechatLogin.result.user.avatarUrl" :size="60" /><strong>{{ wechatLogin.result.user.nickname }}</strong><span>正在登录 {{ wechatLogin.result.device || '浏览器' }}</span></div>
          <p class="wechat-login-description">{{ wechatLogin.result?.binding ? '确认将当前微信绑定到上方账号？仅在你本人发起绑定时继续。' : '请确认这是你正在使用的设备。' }}</p>
          <button
            class="wechat-login-primary"
            :disabled="wechatLogin.busy || desktopBusy"
            @click="confirmWechatLogin(true)"
          >{{ wechatLogin.busy ? '正在确认…' : wechatLogin.result?.binding ? '确认绑定微信' : '确认登录这台设备' }}<AppIcon name="right" :size="16" /></button>
          <button
            class="wechat-login-secondary"
            :disabled="wechatLogin.busy || desktopBusy"
            @click="confirmWechatLogin(false)"
          >取消这次登录</button>
        </template>
        <template v-else-if="wechatLogin.phase === 'done'">
          <span class="wechat-login-success"><AppIcon name="check" :size="30" /></span>
          <p class="wechat-login-description">原设备已完成登录，可以关闭此页面。</p>
        </template>
        <div v-else-if="wechatLogin.phase === 'expired'" class="auth-login-empty"><AppIcon name="refresh" :size="28" /><strong>二维码已过期</strong><p>刷新后，用微信扫一扫继续登录。</p><button class="wechat-login-primary" @click="startWechatLogin">刷新二维码</button></div>
        <template v-else-if="['loading', 'redirecting'].includes(wechatLogin.phase)">
          <div class="wechat-login-connecting" role="status"><span class="wechat-login-spinner" /><strong>{{ wechatLogin.purpose === 'payment' ? '正在核对付款微信身份…' : wechatLogin.phase === 'redirecting' ? '正在前往微信…' : '正在连接微信…' }}</strong><span>{{ wechatLogin.purpose === 'payment' ? '核对完成后将继续支付。' : '请稍候，你仍可关闭窗口使用本地工具。' }}</span></div>
        </template>
        <template v-else-if="wechatLogin.phase === 'outside'">
          <p class="wechat-login-description">请复制链接到微信打开，再确认登录原设备。</p>
          <button class="wechat-login-primary" @click="copyWechatLink"><AppIcon name="copy" :size="17" />{{ wechatLogin.copied ? '登录链接已复制' : '复制登录链接' }}</button>
        </template>
        <button
          v-else-if="wechatLogin.phase === 'idle'"
          class="wechat-login-primary"
          :disabled="wechatLogin.busy || desktopBusy"
          @click="startWechatLogin"
        >{{ inWechat ? '继续微信登录' : '显示登录二维码' }}<AppIcon name="right" :size="16" /></button>
        <p
          v-if="wechatLogin.error"
          class="wechat-login-error"
          role="alert"
        ><AppIcon name="info" :size="16" />{{ wechatLogin.error }}</p>
        <button
          v-if="wechatLogin.phase === 'error'"
          class="wechat-login-primary"
          :disabled="wechatLogin.busy || desktopBusy"
          @click="retryWechatLogin"
        >重新尝试<AppIcon name="refresh" :size="16" /></button>
        <a
          v-if="wechatLogin.qrUrl && (wechatLogin.error || wechatLogin.phase === 'outside')"
          class="wechat-login-link"
          :href="wechatLogin.qrUrl"
        >{{ wechatLogin.qrUrl }}</a>
      </div>
      <PolicyLinks :documents="legalDocuments" />
      <div class="wechat-login-footer"><button :disabled="desktopBusy" @click="closeWechatLogin">{{ wechatLogin.phase === 'done' ? '返回 T方舟' : wechatLogin.purpose === 'bind' ? '取消绑定' : '暂不登录' }}</button></div>
    </div>
  </Modal>
</template>

<style scoped>
.wechat-login-method {
  display: contents;
}
</style>
