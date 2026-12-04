<script setup lang="ts">
import FormControl from '@t-box/ui-kit/FormControl.vue'
import { onMounted, reactive, ref } from 'vue'
import AdminButton from '../components/AdminButton.vue'
import AdminDialog from '../components/AdminDialog.vue'
import { errorMessage, request, save } from '../core/api'
import './identity-settings.css'

interface ReviewAccount { userId: string, phone: string, nickname: string, enabled: boolean, revision: number, lockedUntil: string | null }
const accounts = ref<ReviewAccount[]>([])
const selected = ref<ReviewAccount | null>(null)
const open = ref(false)
const busy = ref(false)
const error = ref('')
const loading = ref(true)
const form = reactive({ phone: '', nickname: 'iOS 审核账号', code: '', enabled: true })
async function load() {
  loading.value = true
  error.value = ''
  try {
    accounts.value = await request('/auth/review-accounts')
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    loading.value = false
  }
}
function edit(account: ReviewAccount | null) {
  selected.value = account
  Object.assign(form, { phone: account?.phone || '', nickname: account?.nickname || 'iOS 审核账号', code: '', enabled: account?.enabled ?? true })
  error.value = ''
  open.value = true
}
function close() {
  error.value = ''
  open.value = false
  form.code = ''
}
async function submit() {
  busy.value = true
  error.value = ''
  try {
    const account = selected.value
    accounts.value = await save<ReviewAccount[]>(account ? `/auth/review-accounts/${account.userId}` : '/auth/review-accounts', account ? { code: form.code, enabled: form.enabled, revision: account.revision } : { phone: form.phone, nickname: form.nickname, code: form.code }, account ? 'PATCH' : 'POST')
    close()
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    busy.value = false
  }
}
onMounted(load)
</script>

<template>
  <section class="panel identity-settings-panel">
    <div class="panel-heading identity-settings-heading"><p>审核账号使用固定手机号和 6 位验证码，不发送短信。只放演示数据，不可关联真实账号。</p><AdminButton
      class="primary"
      :disabled="loading || !!error"
      @click="edit(null)"
    >创建审核账号</AdminButton></div>
    <p
      v-if="error && !open"
      class="alert"
      role="alert"
    >{{ error }} <AdminButton
      class="secondary"
      :disabled="loading"
      @click="load"
    >重试</AdminButton></p>
    <p
      v-if="loading"
      class="empty"
      role="status"
    >正在读取审核账号…</p>
    <div v-else-if="accounts.length" class="table-wrap"><table><thead><tr><th>账号</th><th>手机号</th><th>状态</th><th>操作</th></tr></thead><tbody>
      <tr v-for="account in accounts" :key="account.userId"><td>{{ account.nickname }}<small class="cell-secondary">{{ account.userId }}</small></td><td>{{ account.phone }}</td><td><span class="badge" :class="{ disabled: !account.enabled }">{{ account.enabled ? '已启用' : '已停用' }}</span><small v-if="account.lockedUntil && Date.parse(account.lockedUntil) > Date.now()" class="cell-secondary">暂时锁定至 {{ new Date(account.lockedUntil).toLocaleString('zh-CN') }}</small></td><td><AdminButton @click="edit(account)">管理验证码</AdminButton></td></tr>
    </tbody></table></div>
    <div v-else-if="!error" class="empty"><h3>尚无审核测试账号</h3><p>创建专用账号后，将手机号和固定验证码填写到 App Store Connect。</p></div>
    <p class="identity-settings-note">在 App Store Connect 填写手机号、固定验证码和登录说明。审核人员可直接输入登录，无需点击获取验证码。验证码不回显；如忘记请重新设置。</p>
  </section>
  <AdminDialog
    :open="open"
    :title="selected ? '管理审核账号' : '创建审核账号'"
    :busy="busy"
    @close="close"
  >
    <form
      id="review-account-form"
      class="dialog-form identity-settings-form"
      @submit.prevent="submit"
    >
      <p
        v-if="error"
        class="alert"
        role="alert"
      >{{ error }}</p>
      <fieldset :disabled="busy"><div class="form-grid">
        <label>专用手机号<FormControl
          v-model="form.phone"
          type="tel"
          inputmode="tel"
          maxlength="11"
          :disabled="!!selected"
          required
        /><small>使用你控制的专用号码，不可占用现有用户手机号。</small></label>
        <label>昵称<FormControl
          v-model="form.nickname"
          maxlength="40"
          :disabled="!!selected"
          required
        /></label>
        <label>固定 6 位验证码<FormControl
          v-model="form.code"
          type="password"
          inputmode="numeric"
          autocomplete="new-password"
          maxlength="6"
          pattern="[0-9]{6}"
          :required="!selected"
          :placeholder="selected ? '留空保留，填写则重置' : '请记录并填写到审核信息中'"
        /></label>
        <label v-if="selected" class="check"><FormControl v-model="form.enabled" type="checkbox" />启用审核账号</label>
      </div></fieldset>
      <p class="identity-settings-note">保存修改会撤销该账号所有会话并清除登录锁定。连续输错 5 次锁定 15 分钟。停用后无法登录，不删除账号数据。</p>
    </form>
    <template #footer><AdminButton :disabled="busy" @click="close">取消</AdminButton><AdminButton
      class="primary"
      type="submit"
      form="review-account-form"
      :disabled="busy"
    >保存</AdminButton></template>
  </AdminDialog>
</template>
