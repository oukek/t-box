import { defineInternalErrors } from '@t-box/errors'

export const ErrorCode = defineInternalErrors('APP_NOTIFICATIONS', {
  INTERNAL_PUSH_UNBIND_FAILED: '解绑失败',
  INTERNAL_PUSH_DEVICE_UNREGISTERED: '设备未完成注册',
  INTERNAL_PUSH_NOT_READY: '推送服务尚未就绪，请刷新后重试',
  INTERNAL_REMINDER_UNAVAILABLE: '提醒目标已删除或当前无法访问',
  INTERNAL_APPLICATION_UNAVAILABLE: '应用已卸载或当前不可用',
  INTERNAL_LOGIN_REQUIRED: '请先登录再查看通知',
  INTERNAL_TARGET_UNAVAILABLE: '任务已删除或当前不可访问',
  INTERNAL_CONVERSATION_BUSY: '当前对话正在处理，请稍后再打开此任务',
})
