<script setup lang="ts">
import FormControl from '@t-box/ui-kit/FormControl.vue'
import { onMounted, reactive, ref } from 'vue'
import AdminButton from '../components/AdminButton.vue'
import AdminDialog from '../components/AdminDialog.vue'
import { errorMessage, request, save } from '../core/api'

interface Configuration {
  enabled: boolean
  revision: number
  accessKeyId: string
  hasAccessKeySecret: boolean
  signName: string
  templateCode: string
  codeParameter: string
  dailyLimit: number
}
const configuration = ref<Configuration>()
const form = reactive({ enabled: false, revision: 0, accessKeyId: '', accessKeySecret: '', hasAccessKeySecret: false, signName: '', templateCode: '', codeParameter: 'code', dailyLimit: 100 })
const open = ref(false)
const busy = ref(false)
const error = ref('')
async function load() {
  try {
    configuration.value = await request<Configuration>('/auth/phone')
  } catch (cause) {
    error.value = errorMessage(cause)
  }
}
function edit() {
  Object.assign(form, configuration.value, { accessKeySecret: '' })
  error.value = ''
  open.value = true
}
function close() {
  open.value = false
  form.accessKeySecret = ''
}
async function submit() {
  busy.value = true
  error.value = ''
  try {
    configuration.value = await save<Configuration>('/auth/phone', form, 'PATCH')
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
  <section class="panel">
    <div class="panel-heading">
      <p>阿里云短信 SMS · 首次验证手机号即自动注册，无需单独注册。</p>
      <AdminButton :disabled="!configuration" @click="edit">配置短信登录</AdminButton>
    </div>
    <p
      v-if="error && !open"
      class="alert"
      role="alert"
    >{{ error }}</p>
    <dl v-if="configuration" class="phone-settings-summary">
      <div><dt>手机号注册登录</dt><dd>{{ configuration.enabled ? '已开启' : '未开启 · 客户端隐藏入口' }}</dd></div>
      <div><dt>短信签名</dt><dd>{{ configuration.signName || '未配置' }}</dd></div>
      <div><dt>模板编号</dt><dd>{{ configuration.templateCode || '未配置' }}</dd></div>
      <div><dt>AccessKey 密钥</dt><dd>{{ configuration.hasAccessKeySecret ? '已加密保存' : '未配置' }}</dd></div>
      <div><dt>每日发送限额</dt><dd>{{ configuration.dailyLimit }} 条</dd></div>
    </dl>
    <p v-else class="empty">正在读取配置…</p>
    <p class="muted">关闭后停止短信发码、登录及新绑定，已登录会话和已有绑定保留。客户端默认微信登录，开启后可切换短信登录。</p>
  </section>
  <AdminDialog
    :open="open"
    title="短信登录配置"
    :busy="busy"
    @close="close"
  >
    <form
      id="phone-settings"
      class="dialog-form"
      @submit.prevent="submit"
    >
      <p
        v-if="error"
        class="alert"
        role="alert"
      >{{ error }}</p>
      <fieldset :disabled="busy">
        <div class="form-grid">
          <label class="wide check"><FormControl v-model="form.enabled" type="checkbox" />开启手机号注册登录</label>
          <label>AccessKey ID<FormControl
            v-model="form.accessKeyId"
            autocomplete="off"
            maxlength="128"
          /></label>
          <label>AccessKey Secret<FormControl
            v-model="form.accessKeySecret"
            type="password"
            autocomplete="new-password"
            maxlength="256"
            :placeholder="form.hasAccessKeySecret ? '留空保留已保存的密钥' : '填写密钥'"
          /></label>
          <label>短信签名<FormControl v-model="form.signName" maxlength="128" /></label>
          <label>模板编号<FormControl
            v-model="form.templateCode"
            placeholder="SMS_…"
            maxlength="128"
          /></label>
          <label>验证码变量名<FormControl
            v-model="form.codeParameter"
            placeholder="code"
            maxlength="32"
          /></label>
          <label>每日发送限额<FormControl
            v-model="form.dailyLimit"
            type="number"
            min="1"
            max="100000"
            step="1"
          /></label>
        </div>
      </fieldset>
      <p class="muted">使用已审核的验证码模板，仅支持一个验证码变量。密钥加密保存；更换 AccessKey ID 时需重新填写 Secret。配置保存后生效，无需重启服务。</p>
    </form>
    <template #footer>
      <AdminButton :disabled="busy" @click="close">取消</AdminButton>
      <AdminButton
        class="primary"
        type="submit"
        form="phone-settings"
        :disabled="busy"
      >{{ busy ? '正在保存…' : '保存配置' }}</AdminButton>
    </template>
  </AdminDialog>
</template>

<style scoped>
.phone-settings-summary {
  display: grid;
  gap: 16px;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
}
.phone-settings-summary dd {
  margin: 6px 0 0;
}
</style>
