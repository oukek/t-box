import type { HostMethod } from '@t-box/app-contracts'
import { hostMethods, validId } from '@t-box/app-contracts'
import { SdkErrorCode } from '@t-box/app-sdk'
import { shallowRef } from 'vue'
import { ErrorCode } from '../../error-codes'

export const labels = {
  launch: '开始启动',
  retry: '重新启动',
  ready: '启动完成',
  failed: '启动失败',
  cancelled: '启动取消',
  invalidated: '连接失效',
  rollback: '尝试回滚',
  rolled_back: '已回滚',
  rollbackFailed: '回滚失败',
  damaged: '资源校验失败',
  missing: '资源缺失',
  verified: '资源校验通过',
  repair: '开始修复',
  repaired: '修复完成',
  repairFailed: '修复失败',
  inspectFailed: '校验未完成',
  clean: '缓存已清理',
  cleanFailed: '清理失败',
  sdk: 'SDK 调用失败',
  denied: '权限被拒绝',
} as const
type Kind = keyof typeof labels
const stages = ['resolving', 'resources', 'preparing', 'queued', 'loading', 'connecting', 'rollback'] as const
const codes = new Set([...Object.keys(SdkErrorCode), ...Object.keys(ErrorCode).map((key) => 'APP_' + key)])
export function safeCode(error: unknown) {
  try {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    if (typeof code === 'string' && codes.has(code)) {
      return code
    }
  } catch { /* Untrusted error properties may throw. */ }
  return 'UNKNOWN'
}
interface Detail {
  method?: HostMethod
  error?: unknown
  stage?: string
  duration?: number
}
export interface Diagnostic {
  sequence: number
  time: string
  appId: string
  instance: number
  attempt: number
  kind: Kind
  method?: HostMethod
  code?: string
  stage?: typeof stages[number]
  duration?: number
}

export function createDiagnosticJournal() {
  const rows = shallowRef<readonly Diagnostic[]>([])
  let session = 0
  let sequence = 0
  let instances = 0
  function reset() {
    session++
    instances = sequence = 0
    rows.value = []
  }
  function open(appId: string, maintenance = false) {
    const owner = session
    const instance = maintenance ? 0 : ++instances
    let attempts = 0
    function capture(attempt = attempts): DiagnosticTrace {
      const current = () => owner === session
      function record(kind: Kind, detail: Detail = {}) {
        if (!current() || !validId(appId) || !Object.hasOwn(labels, kind)) {
          return
        }
        const code = 'error' in detail ? safeCode(detail.error) : undefined
        const method = detail.method && hostMethods.includes(detail.method) ? detail.method : undefined
        const duration = Number.isSafeInteger(detail.duration) && detail.duration! >= 0 ? detail.duration : undefined
        const stage = stages.find((value) => detail.stage === value)
        const row = Object.freeze({
          sequence: ++sequence,
          time: new Date().toISOString(),
          appId,
          instance,
          attempt,
          kind: kind === 'sdk' && (code === 'DEVICE_PERMISSION_DENIED' || code === 'PERMISSION_DENIED') ? 'denied' as const : kind,
          method,
          code,
          stage,
          duration,
        })
        rows.value = [row, ...rows.value.slice(0, 199)]
      }
      return { current, record }
    }
    return {
      capture,
      start() {
        const trace = capture(++attempts)
        trace.record(attempts === 1 ? 'launch' : 'retry')
        return trace
      },
    }
  }
  return { rows, open, reset }
}

export interface DiagnosticTrace {
  current(): boolean
  record(kind: Kind, detail?: Detail): void
}
