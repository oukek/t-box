import type { SearchPanelAction, SearchPanelNode } from '@t-box/app-contracts'
import type { ShellSearchPanel } from '@t-box/app-shell-sdk'
import type { Saved } from '@t-box/todo-contracts'
import type { TaskLine } from './agenda'
import { localDay, manifest } from '@t-box/todo-contracts'
import { agenda, loadTasks, taskChange } from './agenda'

interface State {
  rows?: Saved[]
  visible: TaskLine[]
  page: number
  filter: string
  query: string
  retry?: { key: string, change: ReturnType<typeof taskChange>, undo: boolean, step?: string }
  undo?: { target: TaskLine, until: number }
}
// Each key is the host's unique, ephemeral panel session. No account data is shared across windows.
const sessions = new WeakMap<Map<string, string>, State>()
const pageSize = 8
const panel: ShellSearchPanel = {
  previewOnSelect: true,
  menu: { island: { label: '待办事项', symbol: 'checklist', accepts: ['text'] } },
  islandRole: 'tasks',
  usesApi: true,
  async render({ query, action, fields, api, signal, memory, surface, size }) {
    const menu = surface === 'menu' || surface === 'island'
    const compact = surface === 'island' && size === 'compact'
    const state: State = sessions.get(memory) ?? { visible: [], page: 0, filter: 'all', query }
    sessions.set(memory, state)
    const today = localDay()
    const children: SearchPanelNode[] = []
    const actions: SearchPanelAction[] = []
    let refresh: Promise<void> | undefined
    const present = (primary = 'open') => ({ panel: { view: { kind: 'column' as const, children }, actions, primary }, refresh })
    const button = (id: string, text: string, accent = false): SearchPanelNode => {
      actions.push({ id, title: text, type: 'callback' })
      return { kind: 'button', text, action: id, style: accent ? 'accent' : undefined }
    }
    actions.push({ id: 'open', type: 'open', title: '打开待办事项' })
    if (!api) {
      children.push({ kind: 'text', text: '请登录并联网后查看待办事项', style: 'caption' })
      return present()
    }
    const newTask = (hint?: string) => {
      children.push({ kind: 'text', text: '添加到今天', style: 'title' }, { kind: 'field', id: 'title', text: '待办事项', value: fields.title ?? query })
      if (hint) {
        children.push({ kind: 'text', text: hint, style: 'accent' })
      }
      children.push({ kind: 'row', children: [button('save', '添加', true), button('back', '取消')] })
      return present('save')
    }
    if (action === 'create' || (!action && surface === 'island' && size === 'detail' && query.trim())) {
      return newTask()
    }
    let message = ''
    const title = fields.title?.trim() ?? ''
    if (action === 'save' && (!title || title.length > 200)) {
      return newTask('标题需要 1 到 200 个字符')
    }
    if (query !== state.query || action === 'reload' || action === 'back') {
      Object.assign(state, { page: 0, query, retry: undefined })
      if (action === 'reload') {
        state.rows = undefined
      }
    }
    const target = action === 'undo' && state.undo && state.undo.until > Date.now()
      ? state.undo.target
      : action?.startsWith('toggle-') ? state.visible[Number(action.slice(7))] : undefined
    if (action === 'undo' && !target) {
      message = '撤销时间已过，可在应用中恢复'
    }
    if (target || action === 'save' || (action === 'retry' && state.retry)) {
      // Retry the original body, timestamp, UUID and idempotency key. Never
      // toggle a newly fetched row merely because it occupies the same index.
      if (target || (action === 'save' && (state.retry?.change.revision !== 0 || state.retry.change.item.title !== title))) {
        state.retry = { key: crypto.randomUUID(), change: taskChange(target ?? title, today), undo: !!target?.checked, step: target?.step }
      }
      const attempt = state.retry!
      try {
        const saved = await api.invoke<{ revision: number, created: string }>('save', attempt.change, { signal, idempotencyKey: attempt.key })
        signal.throwIfAborted()
        const item = attempt.change.item
        state.rows = [{ item, ...saved }, ...(state.rows ?? []).filter((row) => row.until || row.item.id !== item.id)]
        if (surface === 'island') {
          const completed = agenda(state.rows, today).find((line) => line.item.id === item.id &&
            line.step === attempt.step && line.checked)
          state.undo = completed && !attempt.undo ? { target: completed, until: Date.now() + 8000 } : undefined
        }
        message = action === 'save' ? '已添加到今天' : attempt.undo ? '已恢复为未完成' : '已完成'
        if (action === 'save') {
          state.page = 0
          state.filter = 'all'
        }
        state.retry = undefined
      } catch (error) {
        signal.throwIfAborted()
        if ((error as { code?: string }).code === 'TODO_CONFLICT' || (error as { status?: number }).status === 409) {
          state.rows = state.retry = state.undo = undefined
          message = '事项已在其他窗口更新，已重新读取。请确认后再操作。'
        } else if (action === 'save') {
          return newTask('暂未确认保存结果，可再次点添加重试')
        } else {
          children.push({ kind: 'text', text: '暂未确认操作结果' }, { kind: 'text', text: attempt.change.item.title }, { kind: 'row', children: [button('retry', '重试', true), button('reload', '重新读取')] })
          return present('retry')
        }
      }
    }
    if (state.undo && state.undo.until <= Date.now()) {
      state.undo = undefined
    }
    if (surface === 'island' && !action && !state.undo) {
      state.rows = undefined
    }
    if (!state.rows) {
      try {
        state.rows = await loadTasks(api, signal)
      } catch {
        signal.throwIfAborted()
        children.push({ kind: 'text', text: '暂时无法读取待办事项，请检查网络或应用权限' }, button('reload', '重新读取'))
        return present('reload')
      }
    }
    if (action === 'all' || action === 'due' || (!menu && action === 'done')) {
      state.filter = action
      state.page = 0
    }
    const items = agenda(state.rows, today).filter((line) =>
      (!menu || !line.checked) && line.title.toLowerCase().includes(query.trim().toLowerCase()))
    const filtered = compact
      ? items.filter((line) => !line.date || line.date <= today)
      : items.filter((line) => state.filter === 'done'
          ? line.checked
          : state.filter === 'due' ? !line.checked && !!line.date && line.date <= today : true)
    const last = Math.max(0, Math.ceil(filtered.length / pageSize) - 1)
    state.page = Math.max(0, Math.min(last, state.page + (action === 'next' ? 1 : action === 'previous' ? -1 : 0)))
    state.visible = compact ? filtered.slice(0, state.undo ? 3 : 4) : filtered.slice(state.page * pageSize, (state.page + 1) * pageSize)
    if (!compact) {
      children.push({ kind: 'row', children: [
        ...surface === 'island' ? [] : [{ kind: 'text' as const, style: 'title' as const, text: '待办事项' }, button('reload', '刷新')],
        button('create', '＋ 新增', true),
      ] }, { kind: 'row', children: [
        button('all', menu ? '全部未完成' : '全部', state.filter === 'all'),
        button('due', '今天及逾期', state.filter === 'due'),
        ...menu ? [] : [button('done', '已完成', state.filter === 'done')],
      ] })
    }
    if (state.undo && state.undo.until > Date.now()) {
      children.push(button('undo', '已完成 · 撤销', true))
      const remaining = state.undo.until - Date.now()
      refresh = new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, remaining + 10)
        signal.addEventListener('abort', () => {
          clearTimeout(timer)
          resolve()
        }, { once: true })
      })
    } else if (message) {
      children.push({ kind: 'text', text: message, style: 'accent' })
    }
    if (state.visible.length) {
      children.push({ kind: 'list', children: state.visible.map((line, i) => {
        const id = 'toggle-' + i
        actions.push({ id, title: line.checked ? '撤销完成' : '标记完成', type: 'callback' })
        const date = compact ? (line.date && line.date < today ? '逾期' : '') : line.date === today ? '今天' : line.date || '未安排'
        return { kind: 'item', action: id, text: line.title, checked: line.checked, value: [date, line.item.time].filter(Boolean).join(' ') }
      }) })
    } else {
      children.push({ kind: 'text', style: 'caption', text: query ? '没有匹配的待办事项' : '这里暂时没有事项' })
    }
    if (last > 0 && !compact) {
      const page: SearchPanelNode[] = [{ kind: 'text', text: `${state.page + 1} / ${last + 1}`, style: 'caption' }]
      if (state.page > 0) {
        page.push(button('previous', '上一页'))
      }
      if (state.page < last) {
        page.push(button('next', '下一页'))
      }
      children.push({ kind: 'row', children: page })
    }
    return present()
  },
}

export const todoSearch = { appId: manifest.id, panel }
