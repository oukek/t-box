import type { ClientApplicationModule } from '@t-box/app-shell-sdk'
import type { Owner, TaskQueue, TaskRow } from './queue'
import { SdkErrorCode } from '@t-box/app-sdk'
import { createRequestId } from '../identifiers'
import { request } from '../network'
import { sameOwner } from './queue'

type Providers = NonNullable<NonNullable<ClientApplicationModule['sdk']>['backgroundTasks']>
interface Job {
  id: string
  name: string
  status: 'running' | 'cancelled' | 'failed' | 'completed' | 'interrupted'
  progress: number
  result?: unknown
}

async function processing<T>(owner: Owner, action: string, body: Record<string, unknown>, signal?: AbortSignal) {
  const { generation, releaseId, platform, appId } = owner
  if (platform === 'ios') {
    throw SdkErrorCode.PERMISSION_DENIED()
  }
  const response = await request<{ data: T }>(`/applications/${appId}/processing`, {
    method: 'POST',
    signal,
    body: JSON.stringify({ generation, releaseId, platform, action, ...body }),
  })
  signal?.throwIfAborted()
  return response.data
}

// The queue holds projections only. No executable runner, model input or
// pending submission is ever written to the device journal.
export class ProcessingSync {
  private hidden = new Set<string>()
  private lifetime = new AbortController()
  constructor(private queue: TaskQueue, private valid: (owner: Owner) => boolean, private completed: (row: TaskRow) => void) {}

  reset() {
    this.lifetime.abort()
    this.lifetime = new AbortController()
    this.hidden.clear()
  }

  hide(id: string) {
    this.hidden.add(id)
  }

  async submit(owner: Owner, providers: Providers, name: string, input: unknown, operationId?: string) {
    const signal = this.lifetime.signal
    const job = await processing<Job>(owner, 'submit', { id: createRequestId(), name, input, operationId }, signal)
    signal.throwIfAborted()
    this.hidden.delete(job.id)
    await this.apply(owner, providers, job, signal)
    return job.id
  }

  async refresh(owner: Owner, providers: Providers) {
    const signal = this.lifetime.signal
    const jobs = await processing<Job[]>(owner, 'list', {}, signal)
    for (const job of jobs) {
      await this.apply(owner, providers, job, signal)
    }
    for (const row of [...this.queue.rows]) {
      if (row.server && sameOwner(owner, row.owner) && !jobs.some((item) => item.id === row.id) && Date.now() - row.created > 30 * 60000) {
        this.queue.remove(row)
      }
    }
  }

  private async apply(owner: Owner, providers: Providers, job: Job, signal: AbortSignal) {
    signal.throwIfAborted()
    if (!this.valid(owner) || this.hidden.has(job.id) || !Object.hasOwn(providers, job.name)) {
      return
    }
    const provider = providers[job.name]!
    let row = this.queue.rows.find((item) => item.id === job.id && item.server && sameOwner(owner, item.owner))
    const existing = !!row
    if (!row) {
      this.queue.restore({ id: job.id, owner, server: true, kind: 'processing', title: provider.title, status: 'running', stage: '服务端处理中', created: Date.now(), resultParams: provider.resultParams, controller: new AbortController() })
      row = this.queue.rows.find((item) => item.id === job.id && item.server && sameOwner(owner, item.owner))
    }
    if (!row) {
      throw SdkErrorCode.DEVICE_BUSY('任务已提交，请清理任务列表后查看')
    }
    if (row.status !== 'running') {
      return
    }
    row.progress = Math.min(99, Math.max(row.progress ?? 0, job.progress))
    if (job.status === 'completed') {
      row.stage = '正在同步结果'
      const detail = job.result === undefined ? await processing<Job>(owner, 'get', { id: job.id }, signal) : job
      if (!this.valid(owner) || row.controller.signal.aborted || signal.aborted || row.status !== 'running') {
        return
      }
      row.result = detail.result
      row.progress = 100
      row.stage = '已完成'
      row.status = 'completed'
      if (existing) {
        this.completed(row)
      }
    } else if (job.status !== 'running') {
      row.status = job.status === 'cancelled' ? 'cancelled' : 'failed'
      row.stage = job.status === 'cancelled' ? '已取消' : job.status === 'interrupted' ? '服务端处理中断，请先核实结果' : '处理失败，请检查输入后重新提交'
      row.error = row.status === 'failed' ? row.stage : undefined
    }
  }

  async cancel(row: TaskRow) {
    const result = await processing<Job>(row.owner, 'cancel', { id: row.id }, this.lifetime.signal)
    if (result.status === 'cancelled' && !row.controller.signal.aborted) {
      row.status = 'cancelled'
      row.stage = '已取消'
    }
  }
}
