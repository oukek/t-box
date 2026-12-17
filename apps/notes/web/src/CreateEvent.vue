<script setup lang="ts">
import type { AppClient } from '@t-box/app-sdk'
import { Modal } from '@t-box/ui-kit'
import DateSheetField from '@t-box/ui-kit/DateSheetField.vue'
import FormControl from '@t-box/ui-kit/FormControl.vue'
import TimeSheetField from '@t-box/ui-kit/TimeSheetField.vue'
import { computed, onBeforeUnmount, ref, watch } from 'vue'

const props = defineProps<{ client: AppClient, initialTitle: string }>()
const emit = defineEmits<{ close: [] }>()
const next = new Date()
next.setDate(next.getDate() + 1)
const date = ref([next.getFullYear(), String(next.getMonth() + 1).padStart(2, '0'), String(next.getDate()).padStart(2, '0')].join('-'))
const title = ref(props.initialTitle.slice(0, 100))
const start = ref('09:00')
const end = ref('10:00')
const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone
const busy = ref(false)
const created = ref(false)
const error = ref('')
const controller = new AbortController()
const args = computed(() => ({
  title: title.value.trim(),
  start: `${date.value}T${start.value}`,
  end: `${date.value}T${end.value}`,
  timezone,
}))
let key = crypto.randomUUID()
watch(args, () => {
  key = crypto.randomUUID()
  error.value = ''
})
onBeforeUnmount(() => controller.abort())

async function submit() {
  if (busy.value || created.value || !args.value.title || end.value <= start.value) {
    return
  }
  busy.value = true
  error.value = ''
  try {
    if (!await props.client.runtime.supports('actions.call')) {
      error.value = '当前方舟版本不支持应用间调用，请更新方舟。'
      return
    }
    const actions = await props.client.actions.list()
    const action = actions.find((item) => item.appId === 'calendar' && item.id === 'create-event' && item.version === 1 && item.effect === 'write')
    if (!action) {
      error.value = '日历暂不可用，请检查安装版本和应用授权。'
      return
    }
    await props.client.actions.call({
      appId: action.appId,
      actionId: action.id,
      version: action.version,
      arguments: args.value,
      idempotencyKey: key,
    }, { signal: controller.signal })
    created.value = true
  } catch (cause) {
    error.value = (cause as { code?: string })?.code === 'REQUEST_CANCELLED'
      ? '已取消本次请求'
      : cause instanceof Error ? cause.message : '创建失败，请重试'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <Modal
    open
    :title="created ? '已添加到日历' : '添加到日历'"
    :busy="busy"
    @close="emit('close')"
  >
    <p v-if="created" role="status">{{ title }} · {{ date }} {{ start }}–{{ end }}</p>
    <div v-else class="event-fields">
      <label>日程标题<FormControl
        v-model="title"
        maxlength="100"
        :disabled="busy"
        placeholder="输入日程标题"
      /></label>
      <label>日期<DateSheetField
        v-model="date"
        label="日程日期"
        :disabled="busy"
      /></label>
      <div class="event-times">
        <label>开始<TimeSheetField
          v-model="start"
          label="开始时间"
          :disabled="busy"
        /></label>
        <label>结束<TimeSheetField
          v-model="end"
          label="结束时间"
          :disabled="busy"
        /></label>
      </div>
      <small>{{ timezone }} · 仅发送标题和时间，不包含笔记正文</small>
      <p v-if="end <= start" role="alert">结束时间应晚于开始时间</p>
      <p v-else-if="error" role="alert">{{ error }}</p>
    </div>
    <template #footer>
      <button v-if="created" @click="emit('close')">完成</button>
      <template v-else>
        <button :disabled="busy" @click="emit('close')">取消</button>
        <button
          class="confirm"
          :disabled="busy || !args.title || end <= start"
          @click="submit"
        >{{ busy ? '等待确认…' : '继续' }}</button>
      </template>
    </template>
  </Modal>
</template>

<style scoped>
.event-fields,
.event-times {
  display: grid;
  gap: 14px;
}
.event-times {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.event-fields small {
  opacity: 0.75;
}
.event-fields [role='alert'] {
  color: #b83932;
  margin: 0;
}
.confirm {
  margin-top: 0;
}
</style>
