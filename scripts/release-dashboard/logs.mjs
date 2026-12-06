import { stripVTControlCharacters } from 'node:util'
import { github } from '../local-release-github.mjs'

export function logTarget(context, input) {
  const node = context.graph.find((n) => n.id === input.nodeId)
  const batch = context.batch
  const run = node?.step && batch?.runs?.[node.step.key]
  const job = run?.jobs?.find((j) => j.id === input.jobId)
  if (!job || !Number.isSafeInteger(job.id) || !Number.isSafeInteger(run.id) || !/^[\w.-]+\/[\w.-]+$/.test(batch.repo)) {
    throw new Error('日志不属于当前发布任务，请刷新进度')
  }
  const index = input.stepIndex
  if (index !== undefined && (!Number.isSafeInteger(index) || index < 0 || !job.steps?.[index])) {
    throw new Error('步骤不存在，请刷新进度')
  }
  return { repo: batch.repo, runId: run.id, attempt: run.attempt, job, step: index === undefined ? undefined : job.steps[index], stepIndex: index }
}

export function logText(raw, limit = 200000) {
  const text = stripVTControlCharacters(raw).replaceAll('\r\n', '\n')
  return { text: text.slice(-limit), truncated: text.length > limit }
}

/** Logs stay in bounded process memory, never in release receipts or the browser's storage. */
export function createLogReader(gh = github, now = Date.now) {
  const cache = new Map()
  const pending = new Map()
  return async (target) => {
    const { repo, runId, attempt, job, step, stepIndex } = target
    const key = JSON.stringify([repo, runId, attempt, job.id, stepIndex, job.status, step?.status])
    const saved = cache.get(key)
    if (saved && saved.until > now()) {
      return saved.value
    }
    if (pending.has(key)) {
      return pending.get(key)
    }
    if (pending.size >= 4) {
      return { state: 'waiting', text: '', message: '正在读取其他日志，请稍后刷新。' }
    }
    const task = (async () => {
      let value
      try {
        let number = step?.number
        if (step && !Number.isSafeInteger(number)) {
          // Older local receipts omitted step numbers. GitHub numbers can have gaps.
          const metadata = JSON.parse(await gh(['api', `repos/${repo}/actions/jobs/${job.id}`]))
          const remote = metadata.steps?.[stepIndex]
          if (metadata.run_id !== runId || remote?.name !== step.name || !Number.isSafeInteger(remote.number)) {
            throw new Error('step mismatch')
          }
          number = remote.number
        }
        const endpoint = `repos/${repo}/actions/jobs/${job.id}${step ? `/steps/${number}` : ''}/logs`
        const raw = await gh(['api', endpoint, '-H', 'X-GitHub-Api-Version: 2026-03-10'])
        if (!raw.trim()) {
          throw new Error('日志尚未归档')
        }
        value = { state: 'ready', ...logText(raw), message: job.status === 'completed' ? '任务日志已读取。' : '已读取当前可用日志，任务仍在运行。', updatedAt: new Date(now()).toISOString() }
      } catch (error) {
        const diagnostic = String(error?.stderr || error?.message || '')
        const permission = /HTTP (?:401|403)/.test(diagnostic)
        value = { state: permission ? 'error' : 'waiting', text: '', message: permission ? '无权读取日志，请检查本机 gh 的登录状态和 Actions 读取权限。' : job.status === 'completed' ? '暂时无法读取日志，可能仍在归档、已过保留期或网络不可用。可刷新重试或在 GitHub 查看。' : 'GitHub 暂未提供此任务的可下载日志，稍后自动重试；运行中的实时日志可在 GitHub 查看。' }
      }
      if (cache.size >= 64) {
        cache.delete(cache.keys().next().value)
      }
      cache.set(key, { value, until: now() + (value.state === 'ready' && job.status === 'completed' ? 300000 : value.state === 'waiting' ? 1000 : 10000) })
      return value
    })()
    pending.set(key, task)
    try {
      return await task
    } finally {
      pending.delete(key)
    }
  }
}
