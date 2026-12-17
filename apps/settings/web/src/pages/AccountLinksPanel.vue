<script setup lang="ts">
import type { AccountBindingPreview, AccountChoice, PhoneBindingResult } from '@t-box/shared'
import { appleLoginAvailable, bindApple, bindWechat, identity, request, switchAccount } from '@t-box/app-shell-sdk'
import { AppIcon, Modal } from '@t-box/ui-kit'
import AccountChoices from '@t-box/ui-kit/AccountChoices.vue'
import FormControl from '@t-box/ui-kit/FormControl.vue'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'

const binding = ref<AccountBindingPreview | null>(null)
const accounts = ref<AccountChoice>()
const switchOpen = ref(false)
const selectedUserId = ref('')
const names = { phone: '手机号', wechat: '微信', apple: 'Apple 账号' } as const
type Method = keyof typeof names
function methodInText(kind: Method) {
  return kind === 'apple' ? ' Apple 账号' : names[kind]
}
const appleEnabled = ref(false)
const wechatEnabled = ref(false)
const links = ref<{ phone: string | null, wechat: boolean, apple?: boolean, smsEnabled: boolean, review?: boolean, bindingVersion: string }>()
const manage = ref<Method | null>(null)
const removing = ref<Method | null>(null)
const methods = computed(() => [
  { kind: 'phone', icon: 'lock', enabled: links.value?.smsEnabled, hint: '验证后可用手机号登录' },
  { kind: 'wechat', icon: 'chat', enabled: wechatEnabled.value, hint: '绑定微信，继续使用当前账号的数据' },
  { kind: 'apple', icon: 'user', enabled: appleEnabled.value, hint: '授权后可通过 Apple 登录当前账号' },
] as const)
const current = computed(() => methods.value.find((m) => m.kind === manage.value))
const hasAlternative = computed(() => methods.value.some((m) => m.kind !== manage.value && m.enabled && links.value?.[m.kind]))
const bindingMethod = ref<'phone' | 'apple'>('phone')
let pendingApple: AbortController | undefined
let generation = 0
const open = ref(false)
const busy = ref(false)
const error = ref('')
const phone = ref('')
const code = ref('')
const challenge = ref('')
const remaining = ref(0)
let timer: ReturnType<typeof setInterval> | undefined
async function load() {
  error.value = ''
  const epoch = ++generation
  try {
    const [choices, status, apple, wechat] = await Promise.all([
      request<{ data: AccountChoice }>('/auth/accounts'),
      request<{ data: NonNullable<typeof links.value> }>('/auth/phone/status'),
      appleLoginAvailable(),
      request<{ data: { enabled: boolean } }>('/auth/wechat/configuration').then((r) => r.data.enabled).catch(() => false),
    ])
    if (epoch !== generation) {
      return
    }
    accounts.value = choices.data
    selectedUserId.value = choices.data.selectedUserId
    links.value = status.data
    appleEnabled.value = apple
    wechatEnabled.value = wechat
  } catch (cause) {
    if (epoch !== generation) {
      return
    }
    error.value = cause instanceof Error ? cause.message : '登录方式读取失败'
  }
}
async function connectApple() {
  if (busy.value || !appleEnabled.value) {
    return
  }
  const controller = new AbortController()
  pendingApple = controller
  busy.value = true
  error.value = ''
  try {
    const preview = await bindApple(controller.signal)
    if (preview && !controller.signal.aborted) {
      bindingMethod.value = 'apple'
      binding.value = preview
      manage.value = null
      open.value = true
    }
  } catch (cause) {
    if (!controller.signal.aborted) {
      error.value = cause instanceof Error ? cause.message : 'Apple 授权失败，请重试'
    }
  } finally {
    if (pendingApple === controller) {
      pendingApple = undefined
      busy.value = false
    }
  }
}
function start() {
  bindingMethod.value = 'phone'
  manage.value = null
  binding.value = null
  phone.value = ''
  code.value = ''
  challenge.value = ''
  error.value = ''
  open.value = true
}
watch(phone, () => {
  challenge.value = ''
  code.value = ''
})
watch(() => identity.user?.id, () => {
  generation++
  pendingApple?.abort()
  manage.value = removing.value = null
  binding.value = null
  accounts.value = links.value = undefined
  open.value = switchOpen.value = false
  error.value = phone.value = code.value = challenge.value = ''
  remaining.value = 0
  clearInterval(timer)
  if (identity.user) {
    void load()
  }
})
async function send() {
  if (busy.value || remaining.value || !/^1[3-9]\d{9}$/.test(phone.value)) {
    return
  }
  busy.value = true
  error.value = ''
  try {
    const { data } = await request<{ data: { id: string, retryAfter: number } }>('/auth/phone/bind/send', { method: 'POST', body: JSON.stringify({ phone: phone.value }) })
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
async function bindPhone() {
  if (busy.value || !challenge.value || !/^\d{6}$/.test(code.value)) {
    return
  }
  busy.value = true
  error.value = ''
  try {
    const { data } = await request<{ data: PhoneBindingResult }>('/auth/phone/bind', { method: 'POST', body: JSON.stringify({ phone: phone.value, code: code.value, id: challenge.value }) })
    binding.value = data.binding
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '手机号绑定失败'
  } finally {
    busy.value = false
  }
}
async function confirmBinding() {
  if (!binding.value || busy.value) {
    return
  }
  busy.value = true
  error.value = ''
  try {
    await request(bindingMethod.value === 'apple' ? '/auth/apple/bind/confirm' : '/auth/phone/bind/confirm', { method: 'POST', body: JSON.stringify({ ticket: binding.value.ticket }) })
    open.value = false
    binding.value = null
    await load()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '绑定失败，请重新验证'
  } finally {
    busy.value = false
  }
}
async function changeAccount() {
  if (busy.value || !selectedUserId.value) {
    return
  }
  busy.value = true
  error.value = ''
  try {
    await switchAccount(selectedUserId.value)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '切换失败，请重新登录'
  } finally {
    busy.value = false
  }
}
async function connectWechat() {
  manage.value = null
  busy.value = true
  error.value = ''
  try {
    await bindWechat()
    await load()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '微信绑定失败'
  } finally {
    busy.value = false
  }
}
async function unbind() {
  if (!removing.value || !links.value || busy.value) {
    return
  }
  busy.value = true
  error.value = ''
  try {
    await request('/auth/accounts/unbind', { method: 'POST', body: JSON.stringify({ kind: removing.value, version: links.value.bindingVersion }) })
    removing.value = null
    manage.value = null
    await load()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '解绑失败，请刷新后重试'
  } finally {
    busy.value = false
  }
}
onMounted(load)
onUnmounted(() => {
  generation++
  pendingApple?.abort()
  clearInterval(timer)
})
</script>

<template>
  <div>
    <template v-for="method in methods" :key="method.kind">
      <button
        v-if="links && (method.enabled || links[method.kind])"
        class="profile-action"
        :disabled="busy || links.review"
        @click="error = ''; manage = method.kind"
      >
        <span class="profile-action-icon"><AppIcon :name="method.icon" :size="19" /></span>
        <span>{{ names[method.kind] }}<small>{{ links.review ? '审核账号 · 登录方式由后台维护' : links[method.kind] ? (method.kind === 'phone' ? links.phone : '已绑定') : method.hint }}</small></span>
        <AppIcon name="right" :size="17" />
      </button>
    </template>
    <button
      v-if="accounts && accounts.accounts.length > 1"
      class="profile-action"
      :disabled="busy"
      @click="switchOpen = true"
    >
      <span class="profile-action-icon"><AppIcon name="user" :size="19" /></span><span>切换账号<small>{{ accounts.accounts.length }} 个独立账号</small></span><AppIcon name="right" :size="17" />
    </button>
    <p
      v-if="error && !open && !manage && !removing"
      class="form-error"
      role="alert"
    >{{ error }} <button @click="load">重试</button></p>
  </div>
  <Modal
    :open="!!manage"
    :title="manage ? names[manage] : '登录方式'"
    :busy="busy"
    @close="manage = null"
  >
    <template v-if="manage && links">
      <p class="muted">{{ links[manage] ? (manage === 'phone' ? links.phone : '已绑定' + methodInText(manage)) : '尚未绑定' + methodInText(manage) }}</p>
      <p v-if="!current?.enabled" class="muted">该登录方式暂不可用，无法绑定或更换。</p>
      <p v-if="links[manage] && !hasAlternative" class="muted">至少保留一种可用的登录方式，请先绑定其他登录方式。</p>
      <p v-else class="muted">更换或解绑只影响当前账号，其他账号及业务数据保持不变。</p>
      <p v-if="manage === 'apple' && links.apple" class="muted">更换后，其他设备会退出当前方舟账号。</p>
      <p
        v-if="error"
        class="form-error"
        role="alert"
      >{{ error }}</p>
    </template>
    <template #footer>
      <button
        class="button button-secondary"
        :disabled="busy"
        @click="manage = null"
      >关闭</button>
      <button
        v-if="manage && links?.[manage]"
        class="button button-danger"
        :disabled="busy || !hasAlternative"
        @click="error = ''; removing = manage; manage = null"
      >解绑{{ methodInText(manage) }}</button>
      <button
        v-if="manage"
        class="button button-primary"
        :disabled="busy || !current?.enabled"
        @click="manage === 'phone' ? start() : manage === 'apple' ? connectApple() : connectWechat()"
      >{{ links?.[manage] ? '更换' : '绑定' }}{{ methodInText(manage) }}</button>
    </template>
  </Modal>
  <Modal
    :open="!!removing"
    :title="removing ? '解绑' + methodInText(removing) + '？' : '解绑登录方式'"
    :busy="busy"
    @close="removing = null"
  >
    <p v-if="removing" class="muted">解绑后，你将无法使用这种方式登录当前账号。请确认其他登录方式可用。</p>
    <p class="muted">当前设备保持登录，其他设备将退出。账号昵称、头像及应用数据保留；其他独立账号的绑定不变。</p>
    <p
      v-if="error"
      class="form-error"
      role="alert"
    >{{ error }}</p>
    <template #footer>
      <button
        class="button button-secondary"
        :disabled="busy"
        @click="removing = null"
      >取消</button>
      <button
        class="button button-danger"
        :disabled="busy"
        @click="unbind"
      >{{ busy ? '正在解绑…' : '确认解绑' }}</button>
    </template>
  </Modal>
  <Modal
    :open="open"
    :title="(links?.[bindingMethod] ? '更换' : '绑定') + methodInText(bindingMethod)"
    :busy="busy"
    @close="open = false"
  >
    <div v-if="binding" class="phone-binding-fields">
      <p v-for="change in binding.changes" :key="change">{{ change }}</p>
      <AccountChoices
        v-model="binding.selectedUserId"
        :accounts="binding.accounts"
        readonly
      />
      <p class="muted">仅在这些账号都属于你时确认。数据、余额、昵称和头像各自独立，不会合并。更换绑定不会改变其他账号的登录方式。</p>
      <p
        v-if="error"
        class="form-error"
        role="alert"
      >{{ error }}</p>
    </div>
    <form
      v-else-if="bindingMethod === 'phone'"
      id="bind-phone-form"
      class="phone-binding-fields"
      @submit.prevent="bindPhone"
    >
      <p class="muted">验证手机号后查看绑定或关联方案。手机号已有账号时，可共享登录入口，双方业务数据保持独立。</p>
      <label for="bind-number">手机号</label>
      <div class="binding-number"><span>+86</span><FormControl
        id="bind-number"
        v-model="phone"
        flat
        placeholder="输入 11 位手机号"
        type="tel"
        inputmode="tel"
        autocomplete="tel-national"
        maxlength="11"
        :disabled="busy"
        required
      /></div>
      <label for="bind-code">短信验证码</label>
      <div class="binding-code"><FormControl
                                  id="bind-code"
                                  v-model="code"
                                  placeholder="6 位验证码"
                                  inputmode="numeric"
                                  autocomplete="one-time-code"
                                  maxlength="6"
                                  :disabled="busy"
                                  required
                                />
        <button
          type="button"
          class="button button-secondary"
          :disabled="busy || remaining > 0 || !/^1[3-9]\d{9}$/.test(phone)"
          @click="send"
        >{{ remaining ? `${remaining} 秒后重发` : '获取验证码' }}</button></div>
      <p
        v-if="error"
        class="form-error"
        role="alert"
      >{{ error }}</p>
    </form>
    <template #footer><button
      class="button button-secondary"
      :disabled="busy"
      @click="open = false"
    >取消</button><button
      v-if="binding"
      class="button button-primary"
      :disabled="busy"
      @click="confirmBinding"
    >确认关联</button><button
      v-else
      class="button button-primary"
      form="bind-phone-form"
      :disabled="busy || !challenge || !/^\d{6}$/.test(code)"
    >验证并继续</button></template>
  </Modal>
  <Modal
    :open="switchOpen"
    title="切换账号"
    :busy="busy"
    @close="switchOpen = false"
  >
    <p class="muted">请先保存正在编辑的内容。切换后将重新加载应用，各账号数据独立。</p>
    <AccountChoices
      v-if="accounts"
      v-model="selectedUserId"
      :accounts="accounts.accounts"
      :disabled="busy"
    />
    <p
      v-if="error"
      class="form-error"
      role="alert"
    >{{ error }}</p>
    <template #footer>
      <button
        class="button button-secondary"
        :disabled="busy"
        @click="switchOpen = false"
      >取消</button>
      <button
        class="button button-primary"
        :disabled="busy || selectedUserId === identity.user?.id"
        @click="changeAccount"
      >确认切换</button>
    </template>
  </Modal>
</template>

<style scoped>
.phone-binding-fields,
.phone-binding-fields label {
  display: grid;
  gap: 8px;
}
.phone-binding-fields {
  gap: 16px;
}
#bind-phone-form {
  gap: 8px;
}
#bind-phone-form > p {
  margin: 0 0 8px;
  line-height: 1.65;
}
#bind-phone-form label {
  font-size: 13px;
  font-weight: 550;
}
.binding-number,
.binding-code {
  display: flex;
  align-items: stretch;
  gap: 8px;
  min-width: 0;
}
.binding-number {
  align-items: center;
  padding-inline: 12px;
  height: 40px;
  margin-bottom: 8px;
  border: 1px solid #cfd6dd;
  border-radius: 8px;
}
.binding-number:focus-within {
  border-color: #50677b;
}
.binding-number span {
  font-size: 13px;
  padding-right: 10px;
  border-right: 1px solid #dfe4ea;
}
.binding-number :deep(input) {
  flex: 1;
  width: 0;
  border: 0;
  outline: none;
  background: transparent;
  font: inherit;
}
.binding-code :deep(input) {
  flex: 1;
  width: 0;
}
.binding-code button {
  flex-shrink: 0;
}
</style>
