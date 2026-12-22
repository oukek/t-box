import type { SearchPanelAction, SearchPanelNode } from '@t-box/app-contracts'
import type { ShellSearchPanel } from '@t-box/app-shell-sdk'
import type { AppTimer, TimerAction } from '@t-box/time-contracts'
import { timerState } from '@t-box/time-contracts'

const presets = [5, 15, 25, 45]
const cacheKey = 'time.island.focus.v1'
interface Snapshot { timers: AppTimer[], offset: number }
const label = (minutes: number) => (minutes === 5 ? '休息' : '专注') + ' · ' + minutes + ' 分钟'
const matches = (timer: AppTimer) => presets.some((n) => timer.durationSeconds === n * 60 && timer.label === label(n)) &&
  typeof timer.id === 'string' && /^[a-f\d-]{36}$/i.test(timer.id) && Number.isSafeInteger(timer.revision)
const active = (timer: AppTimer) => ['running', 'paused'].includes(timer.status)
const display = (ms: number) => {
  const seconds = Math.ceil(ms / 1000)
  return [Math.floor(seconds / 60), seconds % 60].map((x) => String(x).padStart(2, '0')).join(':')
}

/**
 * The same revision-checked timers as the Time application. Reuse an earlier preset
 * instead of accumulating a new server timer for every focus interval.
 */
export const focusPanel: ShellSearchPanel['render'] = async ({ action, memory, storage, api, signal, size }) => {
  const actions: SearchPanelAction[] = [{ id: 'open', type: 'open', title: '在时间中查看', params: { tab: 'timers' } }]
  const children: SearchPanelNode[] = []
  const panel = { view: { kind: 'column' as const, children }, actions, primary: 'open' }
  const button = (id: string, title: string, chosen = false): SearchPanelNode => {
    actions.push({ id, title, type: 'callback' })
    return { kind: 'button', text: title, action: id, style: chosen ? 'primary' : 'quiet' }
  }
  let snapshot: Snapshot | undefined
  let offline = false
  let message = ''
  const choice = Number(action?.startsWith('pick-') ? action.slice(5) : memory.get('preset'))
  let minutes = presets.includes(choice) ? choice : 25
  const previous = memory.get('timer')
  const modifying = !!action && ['start', 'pause', 'resume', 'cancel', 'restart'].includes(action)
  try {
    if (api) {
      const before = Date.now()
      const { data } = await api.request<{ data: { timers: AppTimer[], serverNow: string } }>('/time/timers', {}, { signal })
      const offset = Date.parse(data.serverNow) - Math.round((before + Date.now()) / 2)
      if (Number.isFinite(offset)) {
        snapshot = { timers: data.timers.filter(matches), offset }
      }
    }
  } catch {
    signal.throwIfAborted()
  }
  if (!snapshot) {
    offline = true
    const saved = await storage?.get(cacheKey).catch(() => undefined) as Snapshot | undefined
    if (Array.isArray(saved?.timers) && Number.isFinite(saved.offset)) {
      snapshot = { offset: saved.offset, timers: saved.timers.filter((timer) => !!timer && matches(timer)) }
    }
  }
  signal.throwIfAborted()
  if (!snapshot) {
    children.push({ kind: 'text', text: '联网登录后可使用专注计时', style: 'caption' }, button('reload', '重新读取'))
    return { panel }
  }
  const now = Date.now() + snapshot.offset
  const timers = snapshot.timers.map((timer) => ({ ...timer, ...timerState(timer, now) }))
  let timer = timers.find(active)
  if (timer) {
    minutes = timer.durationSeconds / 60
  }
  const selected = timers.find((item) => item.durationSeconds === minutes * 60)
  if (!timer && selected?.status === 'completed' && !action?.startsWith('pick-')) {
    timer = selected
  }
  if (api && modifying && !offline) {
    const target = action === 'start' ? (timer ?? selected) : timer
    const control = action === 'start' ? 'restart' : action as TimerAction
    if ((action === 'start' && timer && active(timer)) ||
      (action !== 'start' && (!target || previous !== target.id + '.' + target.revision))) {
      message = '计时状态已更新'
    } else {
      const path = target ? '/time/timers/' + target.id + '/actions' : '/time/timers'
      const body = target ? { action: control, revision: target.revision } : { label: label(minutes), durationSeconds: minutes * 60 }
      const key = 'pending-' + path + JSON.stringify(body)
      const idempotencyKey = memory.get(key) ?? crypto.randomUUID()
      memory.set(key, idempotencyKey)
      try {
        const { data } = await api.request<{ data: AppTimer }>(path, { method: 'POST', body }, { signal, idempotencyKey })
        signal.throwIfAborted()
        memory.delete(key)
        snapshot.timers = [data, ...timers.filter((t) => t.id !== data.id)]
        timer = data.status === 'cancelled' ? undefined : data
      } catch {
        signal.throwIfAborted()
        message = '计时未确认，请刷新后重试'
      }
    }
  }
  if (!offline && storage) {
    snapshot.timers = snapshot.timers.map((item) => item.status === 'running'
      ? { ...item, remainingMs: item.durationSeconds * 1000 }
      : item)
    const serialized = JSON.stringify(snapshot.timers)
    // Do not feed storage subscriptions back into a continuous refresh loop.
    if (modifying || memory.get('snapshot') !== serialized) {
      memory.set('snapshot', serialized)
      const old = await storage.get(cacheKey).catch(() => undefined) as Snapshot | undefined
      if (JSON.stringify(old?.timers) !== serialized) {
        await storage.set(cacheKey, snapshot).catch(() => {})
      }
    }
  }
  signal.throwIfAborted()
  memory.set('preset', String(minutes))
  memory.set('timer', timer ? timer.id + '.' + timer.revision : '')
  const running = timer?.status === 'running'
  const paused = timer?.status === 'paused'
  const finished = timer?.status === 'completed'
  const remaining = timer?.remainingMs ?? minutes * 60000
  const deadline = timer?.deadline ? Date.parse(timer.deadline) - snapshot.offset : 0
  children.push({ kind: 'text', text: display(remaining), style: 'title' })
  if (offline) {
    children.push({ kind: 'text', text: '离线 · 上次同步的计时', style: 'caption' }, button('reload', '刷新'))
  } else {
    if (!running && !paused) {
      children.push({ kind: 'row', children: presets.map((n) => button('pick-' + n, n === 5 ? '休息 5′' : n + '′', n === minutes)) })
    }
    const primary = running ? 'pause' : paused ? 'resume' : finished ? 'restart' : 'start'
    panel.primary = primary
    const controls = [button(primary, running ? '暂停' : paused ? '继续' : finished ? '再来一次' : '开始', true)]
    if (running || paused || finished) {
      controls.push(button('cancel', '重置'))
    }
    if (size === 'detail') {
      controls.push({ kind: 'button', text: '所有计时', action: 'open' })
    }
    children.push({ kind: 'row', children: controls })
    if (message) {
      children.push({ kind: 'text', text: message, style: 'caption' }, button('reload', '刷新'))
    }
  }
  return { panel, activity: timer && (running || paused)
    ? {
        id: timer.id + '.' + timer.revision,
        title: timer.label,
        detail: paused ? '已暂停' : '计时中',
        endsAt: running ? deadline : 0,
        remainingMs: remaining,
        ...(running && { remindAt: deadline }),
      }
    : undefined }
}
