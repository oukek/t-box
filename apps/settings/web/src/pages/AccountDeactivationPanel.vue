<script setup lang="ts">
import type { AppUser } from '@t-box/shared'
import { identity, logout, request } from '@t-box/app-shell-sdk'
import { Modal } from '@t-box/ui-kit'
import FormControl from '@t-box/ui-kit/FormControl.vue'
import { ref, watch } from 'vue'

const open = ref(false)
const busy = ref(false)
const error = ref('')
const confirmation = ref('')
interface DeactivationProof { ticket: string, user: AppUser }
const proof = ref<DeactivationProof>()

watch(() => identity.user?.id, () => {
  open.value = false
  proof.value = undefined
  confirmation.value = ''
})
async function prepare() {
  if (busy.value) {
    return
  }
  open.value = true
  busy.value = true
  error.value = ''
  proof.value = undefined
  confirmation.value = ''
  const userId = identity.user?.id
  try {
    const { data } = await request<{ data: DeactivationProof }>('/auth/account/deactivation/prepare', { method: 'POST' })
    if (identity.user?.id === userId && data.user.id === userId) {
      proof.value = data
    }
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '账号信息读取失败，请重新打开'
  } finally {
    busy.value = false
  }
}
async function deactivate() {
  if (busy.value || !proof.value || confirmation.value !== '永久停用') {
    return
  }
  if (proof.value.user.id !== identity.user?.id) {
    error.value = '当前账号已变化，请重新打开确认'
    return
  }
  busy.value = true
  error.value = ''
  try {
    await request('/auth/account/deactivation', { method: 'POST', body: JSON.stringify({ ticket: proof.value.ticket, userId: proof.value.user.id, confirmation: confirmation.value }) })
    // The server has already revoked every session; logout also clears local state on 401.
    await logout().catch(() => {})
    open.value = false
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '操作结果未确认，请重新登录核对账号状态'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <button
    class="text-button deactivate-entry"
    :disabled="busy"
    @click="prepare"
  >永久停用当前账号</button>
  <Modal
    :open="open"
    title="永久停用当前账号"
    :busy="busy"
    @close="open = false"
  >
    <div class="deactivation-body">
      <template v-if="proof">
        <p>当前账号：<strong>{{ proof.user.nickname }}</strong></p>
        <p class="muted deactivation-id">账号 ID：{{ proof.user.id }}</p>
        <ul>
          <li>此操作不可恢复。当前账号的全部设备退出，手机号、微信等登录方式解除与该账号的关联。</li>
          <li>其他关联账号不受影响。原手机号或微信没有其他有效账号时，再次注册创建新账号，不恢复旧数据；仍有关联账号时可登录剩余账号。</li>
          <li><strong>这不是删除账号数据。</strong>资料及业务数据继续保留在服务器，目前未设置自动清理期限，不会转入新账号。</li>
          <li>其他成员已有权限的共享内容继续保留；已公开的文件链接不撤回读取权限，仍可能被访问，已下载的副本也不会被收回。</li>
        </ul>
        <p class="muted">如需删除个人信息，请按隐私政策联系 249900679@qq.com。停用前请保存需要的内容，并处理共享空间的管理权限。</p>
        <form id="deactivate-account-form" @submit.prevent="deactivate">
          <label class="deactivation-confirm">输入“永久停用”以确认<FormControl
            v-model="confirmation"
            autocomplete="off"
            :disabled="busy"
            maxlength="4"
          /></label>
        </form>
      </template>
      <p v-else-if="busy" role="status">正在核对当前账号…</p>
      <p
        v-if="error"
        class="form-error"
        role="alert"
      >{{ error }}</p>
    </div>
    <footer class="dialog-footer">
      <button
        class="button button-secondary"
        :disabled="busy"
        @click="open = false"
      >取消</button>
      <button
        form="deactivate-account-form"
        class="button button-danger"
        :disabled="busy || !proof || confirmation !== '永久停用'"
      >{{ busy ? '正在处理…' : '确认永久停用' }}</button>
    </footer>
  </Modal>
</template>

<style scoped>
.deactivate-entry {
  color: var(--muted, #666);
}
.deactivation-body {
  max-height: 58dvh;
  overflow-y: auto;
  line-height: 1.65;
}
.deactivation-body ul {
  padding-left: 1.4em;
}
.deactivation-body li + li {
  margin-top: 8px;
}
.deactivation-id {
  font-size: 12px;
  overflow-wrap: anywhere;
}
.deactivation-confirm {
  display: grid;
  gap: 6px;
  margin: 16px 0;
}
</style>
