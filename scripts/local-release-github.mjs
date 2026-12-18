import { execFile, execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

import { promisify } from 'node:util'
import { missingRun, workflowDispatch } from './local-release-dispatch.mjs'
import { createJobReader, denied, readRetryDelays, retryRead } from './local-release-github-read.mjs'

const execute = promisify(execFile)
export async function github(args) {
  const env = { ...process.env }
  delete env.TBOX_RELEASE_ADMIN_PASSWORD
  const { stdout } = await execute('gh', args, { env, maxBuffer: 64 * 1024 * 1024, timeout: 120000 })
  return stdout.trim()
}

export function jobDetails(run) {
  return (run.jobs || []).map((j) => ({
    name: j.name,
    id: j.databaseId,
    status: j.status,
    conclusion: j.conclusion,
    steps: (j.steps || []).map(({ name, number, status, conclusion, startedAt, completedAt }) => ({ name, number, status, conclusion, startedAt, completedAt })),
  }))
}

export function command(binary, args, inherit = false) {
  const env = { ...process.env }
  delete env.TBOX_RELEASE_ADMIN_PASSWORD
  return execFileSync(binary, args, {
    env,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: inherit ? 'inherit' : ['ignore', 'pipe', 'inherit'],
  })?.trim()
}

export async function waitForWorkflow({ step, record, sha, repo, branch, save, retry, confirm, gh = github, sleep = delay }) {
  const hydrateJobs = createJobReader(gh)
  const call = (args) => gh([...args, '--repo', repo])
  const json = async (args) => JSON.parse(await call(args))
  const { dispatch, recover } = workflowDispatch({ step, record, sha, repo, branch, save, confirm, gh })
  let canRetry = retry && !!record.dispatched
  if (!record.dispatched) {
    await dispatch()
  } else if (!record.id) {
    await recover(canRetry)
    canRetry = false
  }
  let lastStatus
  let misses = 0
  let consecutiveMissing = 0
  let stalePolls = 0
  for (;;) {
    let run
    try {
      run = await json(['run', 'view', String(record.id), '--json', 'databaseId,headSha,headBranch,event,displayTitle,status,conclusion,attempt,jobs'])
      misses = 0
      consecutiveMissing = 0
      delete record.syncError
      delete record.missing
    } catch (error) {
      if (denied(error)) {
        throw new Error('无权读取 GitHub 运行，请检查 gh 登录与 Actions 读取权限')
      }
      consecutiveMissing = missingRun(error, record.id) ? consecutiveMissing + 1 : 0
      if (consecutiveMissing >= 2) {
        consecutiveMissing = 0
        await recover(canRetry)
        canRetry = false
        misses = 0
        continue
      }
      record.syncError = '暂时无法同步 GitHub，保留上次进度'
      save()
      if (++misses >= 6) {
        throw new Error(record.syncError + '，请续跑以重新连接现有运行')
      }
      await sleep(readRetryDelays[misses - 1])
      continue
    }
    if (run.headSha !== sha || (run.databaseId != null && run.databaseId !== record.id) ||
      (run.headBranch && run.headBranch !== branch) || (run.event && run.event !== 'workflow_dispatch') ||
      (record.key && run.displayTitle !== record.key)) {
      throw new Error('运行与本次提交不匹配')
    }
    if (record.retriedAttempt != null && run.attempt === record.retriedAttempt && run.status === 'completed') {
      if (++stalePolls >= 12) {
        throw new Error('GitHub 尚未更新重跑状态，请用「继续本次发布」同步原运行，无需重复派发')
      }
      await sleep(5000)
      continue
    }
    if (record.retriedAttempt != null) {
      canRetry = false
      if (run.attempt !== record.retriedAttempt) {
        delete record.retriedAttempt
      }
    }
    record.jobs = jobDetails(run)
    try {
      await retryRead(() => hydrateJobs(repo, record), { sleep, notify: console.info })
    } catch (error) {
      if (error.permanent) {
        throw error
      }
      // Step metadata is optional for receipt recovery: job logs can still prove the build.
      record.syncError = '步骤详情暂不可用，将继续读取现有任务日志核验构建'
    }
    record.status = run.status
    record.conclusion = run.conclusion
    record.attempt = run.attempt
    record.updatedAt = new Date().toISOString()
    save()
    if (run.status !== lastStatus) {
      console.info(step.label + ' · ' + run.status)
      lastStatus = run.status
    }
    if (run.status === 'completed') {
      if (run.conclusion === 'success') {
        return
      }
      if (step.kind === 'ios' && step.upload) {
        throw new Error(`${step.label} · ${run.conclusion}。为避免重复上传，不自动重跑 iOS；核对 App Store Connect 后递增 ios.buildNumber，使用修订计划重新打包。`)
      }
      if (canRetry && ['failure', 'cancelled', 'timed_out'].includes(run.conclusion)) {
        await call(['run', 'rerun', String(record.id), ...(run.conclusion === 'failure' ? ['--failed'] : [])])
        record.retriedAttempt = run.attempt
        canRetry = false
        record.status = 'queued'
        delete record.conclusion
        save()
      } else {
        const failed = record.jobs.flatMap((j) => j.steps.filter((s) => s.conclusion === 'failure').map((s) => j.name + ' / ' + s.name))
        for (const job of record.jobs.filter((j) => j.conclusion === 'failure')) {
          try {
            const annotations = JSON.parse(await gh(['api', 'repos/' + repo + '/check-runs/' + job.id + '/annotations']))
            for (const item of annotations.filter((a) => a.annotation_level === 'failure').slice(-3)) {
              failed.push(String(item.message).slice(0, 600))
            }
          } catch {
            // Step names and the run link remain available if Checks permissions are absent.
          }
        }
        throw new Error([step.label, run.conclusion, ...failed].join(' · ') + '。修复配置后可用 --resume --retry 重跑此任务。')
      }
    }
    await sleep(5000)
  }
}

export function readReceipt(log, step) {
  if (step.kind === 'ios') {
    const receipts = [...log.matchAll(/iOS release ready: ([\d.]+) \(([1-9]\d*)\), uploaded (true|false)\.\s*$/gm)]
    if (!receipts.length || receipts.some((m) => m[1] !== step.version || m[2] !== String(step.buildNumber) || m[3] !== String(step.upload))) {
      throw new Error('iOS 发布回执与计划的版本、构建号或上传状态不一致')
    }
    return { version: step.version, buildNumber: step.buildNumber, uploaded: step.upload }
  }
  if (step.kind === 'api') {
    return null
  }
  const pattern = step.kind === 'ui'
    ? /Reserved system build: ([a-f0-9-]{36})\s*$/gm
    : /Build registered: ([\w-]+) ([\d.]+), release ([\w.-]+), status (?:published|submitted)\. Publication requires an administrator\.\s*$/gm
  const ids = new Set()
  for (const match of log.matchAll(pattern)) {
    if (step.kind === 'ui') {
      ids.add(match[1])
    } else if (match[1] === step.id && match[2] === step.version) {
      ids.add(match[3])
    }
  }
  if (ids.size !== 1) {
    const error = new Error('运行日志缺少唯一的目标构建回执：' + step.label)
    error.permanent = ids.size > 1
    throw error
  }
  return [...ids][0]
}

async function readWorkflowReceipt(repo, record, step, gh) {
  // Reusable workflows can have an empty CLI run log. Read the producing job directly.
  const marker = step.kind === 'ios' ? '输出 iOS 发布回执' : step.kind === 'ui' ? '获取线上基线并预留版本' : 'Upload to OSS and register submitted version (never publish)'
  const job = record.jobs?.find((j) => j.steps.some((s) => s.name === marker && s.conclusion === 'success'))
  if (job) {
    const log = await gh(['api', 'repos/' + repo + '/actions/jobs/' + job.id + '/logs'])
    return readReceipt(log, step)
  }
  if (record.jobs?.length) {
    const logs = await Promise.all(record.jobs.map((j) => gh(['api', `repos/${repo}/actions/jobs/${j.id}/logs`])))
    return readReceipt(logs.join('\n'), step)
  }
  return readReceipt(await gh(['run', 'view', String(record.id), '--repo', repo, '--log']), step)
}

export function workflowReceipt(repo, record, step, gh = github, options = {}) {
  return retryRead(() => readWorkflowReceipt(repo, record, step, gh), { notify: console.info, ...options })
}
