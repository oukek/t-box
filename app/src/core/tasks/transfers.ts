import type { ApplicationFile } from '@t-box/app-contracts'
import type { Recipe } from './journal'
import type { Owner } from './queue'
import { SdkErrorCode } from '@t-box/app-sdk'
import { request } from '../network'

export interface TransferState {
  id: string
  acquired: boolean
  status: 'running' | 'completed' | 'cancelled' | 'legacy'
  file?: ApplicationFile
  progress: number
  epoch?: number
}

export function leaseHeaders(recipe: Recipe): Record<string, string> {
  const claim = recipe.claim
  if (!claim?.lease?.acquired) {
    return {}
  }
  return { 'X-Task-Lease': [claim.lease.id, claim.lease.epoch, claim.owner].join(':') }
}

export async function transferRequest(owner: Owner, recipe: Recipe, signal?: AbortSignal, action?: 'heartbeat' | 'complete' | 'cancel') {
  const { appId, generation, releaseId, platform } = owner
  const { operationId, owner: token, lease, name } = recipe.claim!
  const transfer = recipe.kind === 'upload'
    ? { name, size: recipe.size, digest: Array.from(atob(recipe.digest!), (c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('') }
    : recipe.kind === 'download' ? { fileId: recipe.fileId } : undefined
  const { data } = await request<{ data: TransferState }>(`/applications/${appId}/task-claims/transfer`, {
    method: 'POST',
    signal,
    timeoutMs: 12000,
    body: JSON.stringify({ operationId, owner: token, kind: recipe.kind, generation, releaseId, platform, transfer: { ...transfer, action, epoch: lease?.epoch } }),
  })
  signal?.throwIfAborted()
  if (!data?.status || (data.acquired && (!data.epoch || !data.id))) {
    throw SdkErrorCode.DEVICE_BUSY('无法确认任务状态')
  }
  return data
}

export function heartbeat(owner: Owner, recipe: Recipe, signal: AbortSignal) {
  const timer = setInterval(() => {
    if (!signal.aborted && navigator.onLine) {
      // Each part and final commit also check the fence, even after a missed beat.
      void transferRequest(owner, recipe, signal, 'heartbeat').catch(() => clearInterval(timer))
    }
  }, 15000)
  return () => clearInterval(timer)
}
