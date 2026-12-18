// GitHub REST 2026-03-10 returns the run directly. Only a lost reply or a
// pre-upgrade batch needs a lookup. Never retry a POST on a transport error.
const apiVersion = 'X-GitHub-Api-Version: 2026-03-10'

export function workflowDispatch({ step, record, sha, repo, branch, save, confirm, gh }) {
  function attach(id) {
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new Error('GitHub 未返回有效的运行 ID，请继续本次发布以核对派发结果')
    }
    record.id = id
    record.url = `https://github.com/${repo}/actions/runs/${id}`
    delete record.missing
    delete record.syncError
    save()
    console.info(step.label, record.url)
  }

  async function dispatch() {
    const remote = await gh(['api', 'repos/' + repo + '/commits/' + encodeURIComponent(branch), '--jq', '.sha'])
    if (remote !== sha) {
      throw new Error('远端分支已变化，请检查本次提交')
    }
    // A resumed legacy commit still has the old workflow input schema.
    const fields = record.key ? { release_key: record.key } : { expected_sha: sha, release_title: step.label }
    const args = ['api', `repos/${repo}/actions/workflows/${step.workflow}/dispatches`, '--method', 'POST', '-H', apiVersion, '-f', 'ref=' + branch]
    for (const [key, value] of Object.entries({ ...step.inputs, ...fields })) {
      args.push(['upload', 'start_services'].includes(key) ? '-F' : '-f', `inputs[${key}]=${value}`)
    }
    if (record.id) {
      record.previousIds = [...(record.previousIds || []), record.id]
    }
    for (const key of ['id', 'url', 'attempt', 'retriedAttempt', 'jobs', 'conclusion', 'syncError', 'missing', 'receipt']) {
      delete record[key]
    }
    Object.assign(record, { dispatched: true, dispatchedAt: new Date().toISOString(), status: 'dispatching', title: record.key || step.label })
    save()
    let reply
    try {
      reply = await gh(args)
    } catch (error) {
      if (/HTTP (?:400|401|403|404|422)\b/.test(String(error.stderr || error.message))) {
        record.dispatched = false
        record.status = 'rejected'
        save()
        throw error
      }
      record.syncError = '派发响应中断，请继续本次发布以核对 GitHub，未自动重复派发'
      save()
      throw new Error(record.syncError, { cause: error })
    }
    attach(JSON.parse(reply || '{}').workflow_run_id)
  }

  async function matches() {
    const args = ['run', 'list', '--repo', repo, '--workflow', step.workflow, '--branch', branch, '--event', 'workflow_dispatch', '--commit', sha, '--limit', '100', '--json', 'databaseId,displayTitle,headSha,createdAt']
    const lower = Date.parse(record.dispatchedAt) - 30000
    if (Number.isFinite(lower)) {
      args.push('--created', '>=' + new Date(lower).toISOString().replace(/\.\d+Z$/, 'Z'))
    }
    const rows = JSON.parse(await gh(args))
    const found = rows.filter((r) => r.headSha === sha && r.displayTitle === (record.title || record.key) && !record.previousIds?.includes(r.databaseId))
    if (found.length > 1 || rows.length >= 100) {
      throw new Error('存在多个可能的运行或查询结果不完整，请核对 GitHub，未重新派发')
    }
    return found[0]
  }

  async function recover(retry) {
    const found = await matches()
    if (found) {
      if (record.id && found.databaseId !== record.id) {
        throw new Error('发现另一条同名运行，请先核对 GitHub，未重复派发')
      }
      if (record.id) {
        throw new Error('GitHub 仍列出原运行，请检查访问权限或稍后续跑')
      }
      if (!record.key) {
        await confirm('派发回执丢失，是否接回同一提交和工作流的运行？', step.label + '\nhttps://github.com/' + repo + '/actions/runs/' + found.databaseId)
      }
      attach(found.databaseId)
      return
    }
    record.missing = true
    record.syncError = record.id ? 'GitHub 已找不到原运行，可能已删除' : 'GitHub 暂未列出匹配的运行'
    save()
    if (step.kind === 'ios' && step.upload) {
      throw new Error(record.syncError + '，请核对 App Store Connect 后递增 ios.buildNumber，修订计划以免重复上传')
    }
    if (!retry) {
      throw new Error(record.syncError + '。确认未在执行且未产生目标产物后，选择「续跑并重试失败任务」或 --resume --retry')
    }
    await confirm('确认重新派发「' + step.label + '」？', record.syncError + '。请先确认没有进行中的同一任务，且部署或候选登记未完成。已完成的其他任务会保留。')
    await dispatch()
  }
  return { dispatch, recover }
}

export function missingRun(error, id) {
  const message = String(error.stderr || error.message)
  return /HTTP 404\b/.test(message) && (!message.includes('/actions/') || message.includes('/actions/runs/' + id + '?') || message.endsWith('/actions/runs/' + id + ')'))
}
