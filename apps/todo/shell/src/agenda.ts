import type { ShellPanelApi } from '@t-box/app-shell-sdk'
import type { Item, Saved } from '@t-box/todo-contracts'
import { calendarTodos, newItem, period, seriesAt, TodoError, toggleCompletion, toggleStepCompletion } from '@t-box/todo-contracts'

interface Page { rows: Saved[], next: string | null, version: number }
export async function loadTasks(api: ShellPanelApi, signal: AbortSignal) {
  for (let attempt = 0; ; attempt++) {
    const rows: Saved[] = []
    let cursor: string | null = null
    let version: number | undefined
    try {
      do {
        const page: Page = await api.invoke('list', { cursor, version }, { signal })
        signal.throwIfAborted()
        if ((version !== undefined && page.version !== version) || (page.next && cursor && page.next <= cursor)) {
          throw TodoError.TODO_CONFLICT()
        }
        rows.push(...page.rows)
        cursor = page.next
        version = page.version
      } while (cursor)
      return rows
    } catch (error) {
      if (attempt || (error as { code?: string }).code !== 'TODO_CONFLICT') {
        throw error
      }
    }
  }
}

export interface TaskLine {
  item: Item
  title: string
  checked: boolean
  date: string
  step?: string
  revision: number
  seriesRevision?: number
}

/**
 * Include undated and overdue tasks, today's recurring instances and plan steps.
 * Use the same snapshot and recurrence rules as the todo app and calendar.
 */
export function agenda(rows: Saved[], today: string) {
  const history = rows.filter((row) => row.until).sort((a, b) => a.until!.localeCompare(b.until!))
  const current = new Map(rows.filter((row) => !row.until).map((row) => [row.item.id, row]))
  const lines: TaskLine[] = []
  for (const { item, revision } of current.values()) {
    if (item.kind === 'task') {
      lines.push({ item, revision, title: item.title, checked: !!item.done, date: item.date || item.due })
    }
  }
  for (const occurrence of calendarTodos(rows, today, today)) {
    const [id, step] = occurrence.id.split('/')
    const stored = current.get(id!)
    if (stored?.item.kind === 'task') {
      continue
    }
    const series = current.get(id!.split('_')[0]!)
    const item = stored?.item ?? (series?.item.kind === 'list' ? period(seriesAt(series.item, history, today), today) : undefined)
    if (item) {
      lines.push({ item, revision: stored?.revision ?? 0, title: occurrence.title, checked: occurrence.done, step, date: today, seriesRevision: item.kind === 'period' ? series?.revision : undefined })
    }
  }
  return lines.sort((a, b) => Number(a.checked) - Number(b.checked) ||
    Number(b.item.urgent) - Number(a.item.urgent) ||
    (a.date || '9999').localeCompare(b.date || '9999') || a.item.time.localeCompare(b.item.time))
}

export function taskChange(line: TaskLine | string, today: string) {
  if (typeof line === 'string') {
    return { item: { ...newItem('task', today), title: line }, revision: 0 }
  }
  const item = structuredClone(line.item)
  if (line.step) {
    toggleStepCompletion(item, line.step, line.date)
  } else {
    toggleCompletion(item)
  }
  return { item, revision: line.revision, seriesRevision: line.seriesRevision }
}
