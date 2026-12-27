import { fork } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createJobReader, readRetryDelays } from '../local-release-github-read.mjs'
import { github } from '../local-release-github.mjs'
import { assertReleaseSource, statePath } from '../local-release-plan.mjs'
import { createDevelopment } from './development.mjs'
import { createEnvironment } from './environment.mjs'
import { createLogReader, logTarget } from './logs.mjs'
import { readPreview } from './read-preview.mjs'
import { createSocketServer } from './socket.mjs'
import { watchWorkbench } from './watch.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const ui = join(root, 'node_modules/.cache/tbox-workbench/ui')
const require = createRequire(new URL('../../app/package.json', import.meta.url))
const { build } = await import(require.resolve('vite'))
console.info('正在准备项目工作台…')
await build({ configFile: fileURLToPath(new URL('./vite.config.mjs', import.meta.url)), logLevel: 'warn' })
const environment = createEnvironment(root)
const development = createDevelopment(root, environment, { onChange: scheduleDevelopment })
const token = randomUUID()
const readLog = createLogReader()
const hydrateJobs = createJobReader(github)
let worker
let activeKey
let activeNode
let failure
let prompt
let origin
let activeView
let sockets
let closing = false

async function snapshot() {
  const pinned = worker ? activeView : undefined
  const data = await readPreview(pinned)
  if ((pinned && !worker) || (!pinned && worker)) {
    return snapshot()
  }
  const { plan, key } = data.view
  const { state, batch, receipt } = data
  const busy = !!worker || data.locked
  const revise = !!state && !state.complete && !batch
  const blocked = (revise && busy && !worker) || (worker && data.changed)
  const complete = !!receipt
  if (!busy && activeKey && activeKey !== key) {
    failure = null
    prompt = null
    activeNode = null
    activeKey = undefined
  }
  if (batch) {
    await Promise.all(Object.values(batch.runs).filter((r) => r.id && !r.missing).map((r) => hydrateJobs(batch.repo, r).catch(() => {})))
  }
  const nodes = data.graph.map((n) => {
    const progress = batch?.progress?.[n.id]
    const run = n.step && batch?.runs[n.step.key]
    let status = 'pending'
    if (complete || n.done) {
      status = 'done'
    } else if (prompt && activeNode === n.id) {
      status = 'confirm'
    } else if (progress?.status === 'failed') {
      status = 'failed'
    } else if (busy && (progress?.status === 'running' || (worker && activeNode === n.id))) {
      status = 'running'
    } else if (!busy && progress?.status === 'running') {
      status = 'paused'
    } else if (activeKey === key && failure && activeNode === n.id && !batch?.progress) {
      status = 'failed'
    }
    return { id: n.id, label: n.label, lane: n.lane, deps: n.deps, status, reason: progress?.error, failures: progress?.failures, jobs: run?.jobs, attempt: run?.attempt, actionStatus: run?.status, updated: run?.updatedAt, syncError: run?.syncError, reusedFrom: run?.reusedFrom, link: run?.id && !run.missing && 'https://github.com/' + batch.repo + '/actions/runs/' + run.id }
  })
  for (const n of nodes) {
    if (n.status === 'pending' && n.deps.some((id) => ['failed', 'blocked'].includes(nodes.find((v) => v.id === id)?.status))) {
      n.status = 'blocked'
    }
  }
  const failed = (activeKey === key && failure) || nodes.filter((n) => n.status === 'failed').map((n) => n.reason).filter(Boolean).join('\n')
  return { context: data, key, token, plan, nodes, complete, completedAt: receipt?.at, busy, blocked: !!blocked, revise, resume: !!batch && !complete, failed, prompt, sha: receipt?.sha || batch?.sha }
}

function start(context, key, resume, retry, revise) {
  activeView = context.view
  activeKey = key
  activeNode = 'prepare'
  failure = null
  prompt = null
  worker = fork(new URL('../local-release.mjs', import.meta.url), [...(revise ? ['--revise'] : []), ...(resume ? ['--resume'] : []), ...(retry ? ['--retry'] : [])], {
    cwd: context.root,
    execArgv: ['--env-file-if-exists=.env.release.local'],
    env: { ...process.env, TBOX_EXPECT_PLAN: key },
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  })
  worker.on('message', (msg) => {
    scheduleRelease()
    if (msg.type === 'node') {
      activeNode = msg.node
    }
    if (msg.type === 'confirm') {
      prompt = { id: msg.id, message: msg.message, details: msg.details }
    }
    if (msg.type === 'failure') {
      failure = msg.message
    }
  })
  worker.on('error', (error) => {
    failure = error.message
    scheduleRelease()
  })
  worker.on('close', (code) => {
    if (code !== 0 && !failure) {
      failure = '执行已中断，请核对进度后继续。'
    }
    worker = null
    prompt = null
    scheduleRelease()
  })
}

const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Content-Security-Policy', `default-src 'self'; connect-src 'self' ${origin?.replace(/^http/, 'ws')}; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`)
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'no-referrer')
  try {
    if ('http://' + req.headers.host !== origin || (req.headers.origin && req.headers.origin !== origin)) {
      res.writeHead(403).end()
      return
    }
    if (req.method === 'GET' && req.url === '/favicon.ico') {
      res.writeHead(204).end()
      return
    }
    if (req.method === 'GET' && (req.url === '/' || /^\/assets\/[\w.-]+\.(?:js|css)$/.test(req.url))) {
      const file = req.url === '/' ? 'index.html' : req.url.slice(1)
      const type = file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html'
      res.setHeader('Content-Type', type + '; charset=utf-8')
      res.end(readFileSync(join(ui, file)))
      return
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    if (req.method === 'GET' && req.url === '/session') {
      res.end(JSON.stringify({ token }))
      return
    }
    res.writeHead(404).end(JSON.stringify({ error: '接口不存在' }))
  } catch (error) {
    res.writeHead(409).end(JSON.stringify({ error: error.message }))
  }
})

let developmentTimer
let releaseTimer
let releaseReading = false
let releaseDirty = false
let latestRelease
let latestReleaseError
function developmentState(peer, reset = false) {
  const value = development.snapshot(reset ? 0 : peer.cursor || 0)
  value.apiOrigin ||= `http://127.0.0.1:${Number(environment.values().PORT) || 6868}`
  peer.event('development', { ...value, reset: reset || value.startedAt !== peer.startedAt })
  peer.cursor = value.cursor
  peer.startedAt = value.startedAt
}
function scheduleDevelopment() {
  if (developmentTimer) {
    return
  }
  developmentTimer = setTimeout(() => {
    developmentTimer = undefined
    for (const peer of sockets.peers) {
      try {
        developmentState(peer)
      } catch (error) {
        peer.event('development-error', error.message)
      }
    }
  }, 40)
}
function scheduleRelease() {
  releaseDirty = true
  if (releaseTimer) {
    return
  }
  releaseTimer = setTimeout(() => {
    releaseTimer = undefined
    void refreshRelease()
  }, 120)
}
async function refreshRelease() {
  if (releaseReading || !sockets.peers.size) {
    return
  }
  releaseReading = true
  releaseDirty = false
  try {
    const { context: _context, ...value } = await snapshot()
    latestRelease = value
    latestReleaseError = null
    for (const peer of sockets.peers) {
      peer.event('release', value)
      if (peer.logTarget) {
        void pushLog(peer)
      }
    }
  } catch (error) {
    latestReleaseError = error.message
    for (const peer of sockets.peers) {
      peer.event('release-error', error.message)
    }
  } finally {
    releaseReading = false
    if (releaseDirty) {
      scheduleRelease()
    }
  }
}
async function pushLog(peer) {
  clearTimeout(peer.logTimer)
  if (!peer.logTarget || peer.logReading) {
    return
  }
  const target = peer.logTarget
  peer.logReading = true
  let retry = false
  try {
    const state = await snapshot()
    if (target.key !== state.key) {
      throw new Error('计划已变化，请重新打开节点')
    }
    const resolved = logTarget(state.context, target)
    if (target.attempt !== state.nodes.find((n) => n.id === target.nodeId)?.attempt) {
      throw new Error('任务已重试，请重新选择日志')
    }
    const value = await readLog(resolved)
    if (target === peer.logTarget) {
      const exhausted = value.state === 'waiting' && (peer.logMisses || 0) >= 5
      peer.event('release-log', { subscription: target.subscription, ...value, ...(exhausted && { message: value.message + ' 已重试 5 次，可点击重新读取。' }) })
    }
    peer.logMisses = value.state === 'waiting' ? (peer.logMisses || 0) + 1 : 0
    retry = (value.state === 'waiting' && peer.logMisses <= 5) || (value.state === 'ready' && resolved.job.status !== 'completed')
  } catch (error) {
    if (target === peer.logTarget) {
      peer.event('release-log', { subscription: target.subscription, state: 'error', message: error.message })
    }
  } finally {
    peer.logReading = false
    // GitHub's download API is not a stream. Only subscribed remote logs retry here.
    if (sockets.peers.has(peer) && peer.logTarget) {
      if (target !== peer.logTarget) {
        void pushLog(peer)
      } else if (retry) {
        peer.logTimer = setTimeout(pushLog, peer.logMisses ? readRetryDelays[peer.logMisses - 1] : 10000, peer)
      }
    }
  }
}
function sendGuide(peers) {
  let guide
  try {
    guide = { markdown: readFileSync(join(root, '更新与发布清单.md'), 'utf8') }
  } catch (error) {
    guide = { error: '读取更新与发布清单.md 失败：' + error.message }
  }
  for (const peer of peers) {
    peer.event('release-guide', guide)
  }
}
sockets = createSocketServer(server, {
  origin: () => origin,
  token,
  connect(peer) {
    sendGuide([peer])
    try {
      developmentState(peer, true)
      peer.event('environment', environment.snapshot())
    } catch (error) {
      peer.event('development-error', error.message)
    }
    if (latestRelease) {
      peer.event('release', latestRelease)
    }
    if (latestReleaseError) {
      peer.event('release-error', latestReleaseError)
    }
    scheduleRelease()
    return () => {
      clearTimeout(peer.logTimer)
      peer.logTarget = null
    }
  },
  async request(method, input, peer) {
    if (closing) {
      throw new Error('工作台正在关闭')
    }
    if (method === 'release.refresh') {
      scheduleRelease()
      return {}
    }
    if (method === 'environment.read') {
      return environment.snapshot()
    }
    if (method === 'environment.save') {
      const result = environment.save(input)
      for (const client of sockets.peers) {
        client.event('environment', result)
      }
      scheduleDevelopment()
      return result
    }
    const action = { 'development.start': 'start', 'development.stop': 'stop', 'development.restart': 'restart' }[method]
    if (action) {
      await development[action]()
      scheduleDevelopment()
      return {}
    }
    if (method === 'logs.unsubscribe') {
      peer.logTarget = null
      clearTimeout(peer.logTimer)
      return {}
    }
    if (method === 'logs.subscribe') {
      if (typeof input.subscription !== 'string' || input.subscription.length > 100) {
        throw new Error('日志订阅无效')
      }
      peer.logMisses = 0
      peer.logTarget = input
      void pushLog(peer)
      return {}
    }
    if (!['release.start', 'release.answer'].includes(method)) {
      throw new Error('未知操作')
    }
    const state = await snapshot()
    assertReleaseSource(state.plan)
    if (input.key !== state.key || state.blocked || state.complete) {
      throw new Error('计划已执行或已变化，请核对当前进度')
    }
    if (method === 'release.start' && !state.busy && !worker) {
      start(state.context, state.key, state.resume && input.revise !== true, state.resume && input.retry === true, state.revise || (state.resume && input.revise === true))
    } else if (method === 'release.answer' && worker && prompt && prompt.id === input.id) {
      const id = prompt.id
      prompt = null
      worker.send({ id, accept: input.accept === true })
    } else {
      throw new Error('当前步骤已改变，请核对进度')
    }
    scheduleRelease()
    return {}
  },
})
const unwatch = watchWorkbench(root, statePath, {
  release: scheduleRelease,
  guide: () => sendGuide(sockets.peers),
  environment() {
    scheduleDevelopment()
    try {
      for (const peer of sockets.peers) {
        peer.event('environment', environment.snapshot())
      }
    } catch (error) {
      for (const peer of sockets.peers) {
        peer.event('development-error', error.message)
      }
    }
  },
  error(error) {
    for (const peer of sockets.peers) {
      peer.event('release-error', '文件监听失败，请重启工作台：' + error.message)
    }
  },
})
server.on('error', (err) => {
  unwatch()
  sockets.close()
  clearTimeout(releaseTimer)
  clearTimeout(developmentTimer)
  console.error(err.message)
  process.exitCode = 1
})
server.listen(Number(process.env.TBOX_RELEASE_PORT || 4186), '127.0.0.1', () => {
  origin = 'http://127.0.0.1:' + server.address().port
  console.info('方舟项目工作台：' + origin)
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    if (closing) {
      return
    }
    closing = true
    unwatch()
    clearTimeout(releaseTimer)
    clearTimeout(developmentTimer)
    sockets.close()
    while (development.snapshot().busy) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    await development.stop().catch((error) => console.error(error.message))
    server.close(() => process.exit(0))
  })
}
