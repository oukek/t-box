import { defineInternalErrors } from '@t-box/errors'

export const ErrorCode = defineInternalErrors('UI_DIALOG', {
  HOST_UNAVAILABLE: '未配置当前作用域的弹窗容器',
  COMPONENT_UNREGISTERED: '未注册弹窗组件',
})
