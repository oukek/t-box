import type { ApplicationContext, ApplicationTask } from '@t-box/app-contracts'
import type { Recipe } from './journal'
import { SdkErrorCode } from '@t-box/app-sdk'
import { shallowReactive } from 'vue'
import { createRequestId } from '../identifiers'

export type Owner = Pick<ApplicationContext, 'appId' | 'generation' | 'releaseId' | 'subject' | 'platform'>
export interface TaskRunner {
  recipe?: Recipe
  owner: Owner
  kind: ApplicationTask['kind']
  title: string
  prepare?: (signal: AbortSignal) => Promise<void>
  run: (signal: AbortSignal, report: (stage: string, progress?: number) => void) => Promise<{ result: unknown, file?: File }>
  resultParams?: (id: string) => Record<string, string>
}
export interface TaskRow extends ApplicationTask {
  recipe?: Recipe
  owner: Owner
  server?: boolean
  restored?: boolean
  persisted?: boolean
  manualRetry?: boolean
  waitingForNetwork?: boolean
  standby?: boolean
  connectionFailures?: number
  created: number
  file?: File
  resultParams?: TaskRunner['resultParams']
  controller: AbortController
  prepare?: TaskRunner['prepare']
  run?: TaskRunner['run']
}
export function sameOwner(a: Owner, b: Owner) {
  return a.appId === b.appId && a.generation === b.generation && a.releaseId === b.releaseId && a.subject === b.subject && a.platform === b.platform
}
export function snapshot(row: TaskRow, includeResult = false): ApplicationTask {
  const { id, kind, title, status, stage, error, progress } = row
  return { id, kind, title, status, stage, error, progress, ...(includeResult && status === 'completed' ? { result: row.result } : {}) }
}

export class TaskQueue {
  readonly rows = shallowReactive<TaskRow[]>([])
  private active = 0

  constructor(
    private authorize: (owner: Owner, signal: AbortSignal, recipe?: Recipe) => Promise<void | boolean | { waiting: number } | { stop: () => void } | { result: unknown }>,
    private changed: (row: TaskRow, removed?: boolean) => void | Promise<void> = () => {},
    private exclusive: (row: TaskRow, execute: () => Promise<void>) => Promise<boolean> = async (_, execute) => {
      await execute()
      return true
    },
  ) {}

  restore(row: TaskRow) {
    if (this.rows.some((item) => item.id === row.id) || this.rows.length >= 20 || this.rows.filter((item) => item.owner.appId === row.owner.appId).length >= 10) {
      return
    }
    row.restored = true
    this.rows.push(shallowReactive(row))
    this.pump()
  }

  clearFileCache() {
    for (const row of this.rows) {
      if (row.status === 'completed' && row.kind !== 'processing') {
        row.file = undefined
      }
    }
  }

  async checkpoint(recipe: Recipe) {
    const row = this.rows.find((item) => item.recipe === recipe)
    if (row) {
      await this.changed(row)
    }
  }

  add(task: TaskRunner) {
    if (this.rows.length >= 20 || this.rows.filter((row) => row.owner.appId === task.owner.appId).length >= 10) {
      throw SdkErrorCode.DEVICE_BUSY('任务列表已满，请先清理已结束的任务')
    }
    const id = createRequestId()
    this.rows.unshift(shallowReactive<TaskRow>({ ...task, id, created: Date.now(), status: 'queued', stage: '等待执行', controller: new AbortController() }))
    this.changed(this.rows[0]!)
    this.pump()
    return id
  }

  cancel(row: TaskRow) {
    if (row.status !== 'running' && row.status !== 'queued') {
      return
    }
    row.status = 'cancelled'
    this.releasePayload(row)
    row.prepare = undefined
    row.stage = '已取消'
    row.controller.abort()
    row.run = undefined
    this.changed(row)
  }

  retry(row: TaskRow) {
    if (row.status !== 'failed' || !row.run || !this.rows.includes(row)) {
      return
    }
    row.controller.abort()
    row.controller = new AbortController()
    row.status = 'queued'
    row.stage = '等待执行'
    row.progress = undefined
    row.error = undefined
    row.connectionFailures = 0
    row.manualRetry = true
    this.pump()
  }

  remove(row: TaskRow) {
    const index = this.rows.indexOf(row)
    if (index >= 0) {
      this.rows.splice(index, 1)
      row.controller.abort()
      row.run = undefined
      row.file = undefined
      row.result = undefined
      this.changed(row, true)
    }
  }

  private releasePayload(row: TaskRow) {
    if (row.recipe?.kind === 'upload') {
      delete row.recipe.bytes
    } else if (row.recipe?.kind === 'download') {
      delete row.recipe.prefix
    }
  }

  reconnect() {
    for (const row of this.rows) {
      if (row.waitingForNetwork) {
        row.waitingForNetwork = false
      }
    }
    this.pump()
  }

  private pump() {
    while (this.active < 3) {
      const row = [...this.rows].reverse().find((item) => item.status === 'queued' && !item.waitingForNetwork && !item.standby)
      if (!row) {
        return
      }
      this.active++
      row.status = 'running'
      void this.runExclusive(row).finally(() => {
        this.active--
        this.pump()
      })
    }
  }

  private async runExclusive(row: TaskRow) {
    try {
      const acquired = await this.exclusive(row, () => this.execute(row))
      // A peer owns this journal entry. Never cancel or delete its task.
      const index = this.rows.indexOf(row)
      if (!acquired && index >= 0) {
        this.rows.splice(index, 1)
      }
    } catch {
      if (!row.controller.signal.aborted && row.status === 'running') {
        row.status = 'failed'
        row.stage = '无法确认任务执行状态，请稍后重试'
      }
    }
  }

  private async execute(row: TaskRow) {
    const { signal } = row.controller
    let stop: (() => void) | undefined
    const report = (stage: string, progress?: number) => {
      if (!signal.aborted && row.status === 'running') {
        row.stage = stage
        row.progress = progress === undefined ? undefined : Math.max(0, Math.min(99, Math.floor(progress)))
      }
    }
    try {
      signal.throwIfAborted()
      if (row.manualRetry) {
        row.manualRetry = false
        await this.changed(row)
        signal.throwIfAborted()
      }
      if (row.prepare) {
        report('保存上传进度')
        await row.prepare(signal)
        signal.throwIfAborted()
        row.prepare = undefined
      }
      report('检查授权')
      const acquired = await this.authorize(row.owner, signal, row.recipe)
      if (acquired && typeof acquired === 'object' && 'stop' in acquired) {
        stop = acquired.stop
      }
      signal.throwIfAborted()
      if (acquired && typeof acquired === 'object' && 'waiting' in acquired) {
        row.standby = true
        row.status = 'queued'
        row.stage = '其他设备执行中 · 等待接手'
        row.progress = acquired.waiting
        let timer: ReturnType<typeof setTimeout>
        const cancel = () => clearTimeout(timer)
        const resume = () => {
          signal.removeEventListener('abort', cancel)
          row.standby = false
          this.pump()
        }
        timer = setTimeout(resume, 3000)
        signal.addEventListener('abort', cancel, { once: true })
        return
      }
      if (acquired === false) {
        this.releasePayload(row)
        row.run = undefined
        row.status = 'cancelled'
        row.stage = '该操作已有任务处理，未重复执行'
        await this.changed(row)
        return
      }
      const remote = acquired && typeof acquired === 'object' && 'result' in acquired
      const output = remote ? { result: acquired.result, file: undefined } : await row.run!(signal, report)
      signal.throwIfAborted()
      this.releasePayload(row)
      row.file = output.file
      row.result = output.result
      row.progress = 100
      row.stage = remote ? '已在其他设备完成' : '已完成'
      row.status = 'completed'
      row.run = undefined
      await this.changed(row)
    } catch (cause) {
      if (!signal.aborted) {
        const resumable = row.kind === 'download' || (row.recipe?.kind === 'upload' && row.recipe.mode !== 'legacy')
        const offline = globalThis.navigator?.onLine === false
        const lostLease = row.recipe?.claim?.lease?.acquired && cause instanceof Error && 'code' in cause && String(cause.code).endsWith('APP_RUNTIME_EXPIRED')
        const transient = lostLease || (cause instanceof Error && 'code' in cause && /_(?:SERVER_UNREACHABLE|REQUEST_TIMED_OUT|NETWORK_REQUIRED)$/.test(String(cause.code)))
        const attempts = row.connectionFailures ?? 0
        if (resumable && (offline || (transient && attempts < 3))) {
          if (!offline) {
            row.connectionFailures = attempts + 1
            const timer = setTimeout(() => {
              if (!signal.aborted && row.status === 'queued' && row.waitingForNetwork) {
                row.waitingForNetwork = false
                this.pump()
              }
            }, 1500 * 2 ** attempts)
            signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
          }
          row.waitingForNetwork = true
          row.stage = '等待网络恢复'
          row.status = 'queued'
          await this.changed(row)
          return
        }
        row.error = cause instanceof Error ? cause.message : '执行失败，请重试'
        row.stage = '执行失败'
        row.status = 'failed'
        await this.changed(row)
      }
    } finally {
      stop?.()
    }
  }
}
