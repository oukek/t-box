import { setTimeout as delay } from 'node:timers/promises'

export const readRetryDelays = [2000, 4000, 8000, 16000, 32000]
export function denied(error) {
  return /HTTP (?:401|403)/.test(String(error?.stderr || error?.message || ''))
}
export async function retryRead(read, { sleep = delay, notify = () => {} } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await read()
    } catch (error) {
      if (denied(error) || attempt === readRetryDelays.length || error.permanent) {
        throw error
      }
      const wait = readRetryDelays[attempt]
      notify(`读取 GitHub 结果失败，${wait / 1000} 秒后重试（${attempt + 1}/5）`)
      await sleep(wait)
    }
  }
}

export function createJobReader(gh) {
  const cache = new Map()
  return async (repo, run) => {
    await Promise.all((run.jobs || []).map(async (job) => {
      if (job.steps?.length) {
        return
      }
      const key = `${repo}/${run.id}/${job.id}/${run.attempt}/${job.status}`
      let item = cache.get(key)
      if (!item || item.until < Date.now()) {
        item = { until: Date.now() + 10000, value: gh(['api', `repos/${repo}/actions/jobs/${job.id}`, '-H', 'X-GitHub-Api-Version: 2022-11-28']).then(JSON.parse) }
        cache.set(key, item)
      }
      try {
        const remote = await item.value
        if (remote.run_id !== run.id || remote.id !== job.id) {
          const error = new Error('GitHub 任务不属于当前运行')
          error.permanent = true
          throw error
        }
        job.steps = (remote.steps || []).map((s) => ({ name: s.name, number: s.number, status: s.status, conclusion: s.conclusion, startedAt: s.started_at, completedAt: s.completed_at }))
        if (job.status === 'completed' && job.steps.length) {
          item.until = Infinity
        }
      } catch (error) {
        cache.delete(key)
        throw error
      }
    }))
  }
}
