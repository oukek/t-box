import type { DeviceCapability } from '@t-box/app-contracts'
import { SdkErrorCode } from '@t-box/app-sdk'
import { shallowReactive } from 'vue'

interface ConsentPrompt {
  appName: string
  title?: string
  description?: string
  details?: string
  fields?: { label: string, value: string }[]
  capabilities: DeviceCapability[]
}
export const deviceConsent = shallowReactive<{ current: (ConsentPrompt & { resolve(allowed: boolean): void }) | null }>({ current: null })
/** System permission dialogs and our app-scoped consent must never overlap. */
async function requestConsent(prompt: ConsentPrompt, signal?: AbortSignal) {
  if (signal?.aborted) {
    throw SdkErrorCode.REQUEST_CANCELLED()
  }
  if (deviceConsent.current) {
    throw SdkErrorCode.DEVICE_BUSY()
  }
  return new Promise<boolean>((resolve) => {
    let settled = false
    const abort = () => finish(false)
    function finish(allowed: boolean) {
      if (settled) {
        return
      }
      settled = true
      signal?.removeEventListener('abort', abort)
      deviceConsent.current = null
      resolve(allowed)
    }
    signal?.addEventListener('abort', abort, { once: true })
    deviceConsent.current = { ...prompt, resolve: finish }
  })
}

export function requestDeviceConsent(appName: string, capabilities: DeviceCapability[], signal?: AbortSignal) {
  return requestConsent({ appName, capabilities }, signal)
}

export function requestActionConsent(title: string, action: string, writes: boolean, signal?: AbortSignal) {
  return requestConsent({ appName: title, capabilities: [], description: `保存后，可从系统快捷指令执行“${action}”。${writes ? '该动作会写入应用数据，运行时会按本次配置执行，请确认参数。' : '运行时返回计算或查询结果。'}云端动作需要联网和有效登录。` }, signal)
}

export function requestCrossApplicationConsent(appName: string, target: string, action: string, details: string, signal: AbortSignal, writeSchema?: Record<string, unknown>) {
  if (writeSchema) {
    const properties = writeSchema.properties as Record<string, { title?: string }> | undefined
    const fields = Object.entries(JSON.parse(details) as Record<string, unknown>).map(([key, value]) => ({
      label: properties?.[key]?.title || key,
      value: typeof value === 'string' ? value : JSON.stringify(value),
    }))
    return requestConsent({
      appName,
      title: action,
      fields,
      capabilities: [],
      description: `允许“${appName}”在“${target}”中执行“${action}”？确认后将写入以下内容。`,
    }, signal)
  }
  return requestConsent({ appName, title: '应用动作请求', description: `允许“${appName}”将以下参数发送给“${target}”，执行“${action}”并接收结果？`, details, capabilities: [] }, signal)
}
