<script setup lang="ts">
import { useTemplateRef } from 'vue'
import {
  enableDeviceReminders,
  reminderStatus,
  requestExactAlarms,
  syncDeviceReminders,
} from './client'

const panel = useTemplateRef<HTMLDetailsElement>('panel')
defineExpose({
  reveal() {
    if (panel.value) {
      panel.value.open = true
      panel.value.scrollIntoView({ block: 'center' })
    }
  },
})
</script>

<template>
  <details ref="panel" class="reminder-settings">
    <summary>提醒设置</summary>
    <template v-if="reminderStatus.platform === 'web'">
      <p>网页版仅在页面打开时显示提醒；关闭页面后不会发出通知。</p>
      <button class="temporal-text-button" @click="enableDeviceReminders">使用后台系统通知</button>
    </template>
    <template v-else>
      <p>
        {{
          reminderStatus.state === "granted"
            ? `已授权系统通知，已安排 ${reminderStatus.scheduled} 条本机提醒。`
            : reminderStatus.state === "denied" && reminderStatus.platform === "macos"
              ? "系统通知已被拒绝，请在「系统设置 → 通知」中允许方舟发送通知。"
              : "尚未启用本机系统通知。"
        }}{{
          reminderStatus.truncated
            ? "仅安排最近 48 条，打开应用后会继续补充。"
            : ""
        }}
      </p>
      <button class="temporal-text-button" @click="enableDeviceReminders">
        {{
          reminderStatus.state === "granted" ? "检查提醒权限" : "启用系统通知"
        }}
      </button><button class="temporal-text-button" @click="syncDeviceReminders(true)"> 同步提醒</button><template
        v-if="reminderStatus.platform === 'android' && !reminderStatus.exact"
      >
        <p>
          Android 尚未授权精确闹钟，后台提醒可能延迟；系统省电设置也会影响提醒。
        </p>
        <button class="temporal-text-button" @click="requestExactAlarms">
          打开精确提醒设置
        </button>
      </template>
    </template>
    <p v-if="reminderStatus.error" role="alert">
      {{ reminderStatus.error }}
    </p>
    <p>日历全天事件在事件时区上午 9 点提醒。提醒仅对已同步的当前设备生效。</p>
  </details>
</template>

<style scoped>
.reminder-settings {
  margin-top: 22px;
  padding-top: 16px;
  border-top: 1px solid #e1e8e4;
  font-size: 12px;
  color: #6f8b7a;
}
.reminder-settings summary {
  cursor: pointer;
  width: fit-content;
}
.reminder-settings p {
  font-size: 11px;
  line-height: 1.9;
  color: #8a9b91;
}
.reminder-settings button {
  margin-right: 15px;
}
</style>
