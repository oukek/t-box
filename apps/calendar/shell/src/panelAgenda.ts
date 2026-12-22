import type { ShellPanelApi, ShellSearchPanel } from '@t-box/app-shell-sdk'
import type { CalendarOccurrence, CalendarTodo, HolidayYearSnapshot } from '@t-box/calendar-contracts'
import { parseHolidayDataset } from '@t-box/calendar-contracts'

type Store = Parameters<ShellSearchPanel['render']>[0]['storage']
interface Appointment {
  id: string
  from: string
  to: string
  title: string
  time: string
  done: boolean
}
export interface MonthAgenda {
  month: string
  years: HolidayYearSnapshot[]
  events: Appointment[]
  todos: Pick<CalendarTodo, 'date' | 'title' | 'time'>[]
  partial: boolean
  truncated: boolean
}

interface CachedYear { snapshot: HolidayYearSnapshot, fetchedAt: number }
function validYear(value: unknown, year: number): value is CachedYear {
  const row = value as CachedYear
  if (!Number.isFinite(row?.fetchedAt) || row.snapshot?.year !== year || row.snapshot.region !== 'CN' ||
    !Number.isInteger(row.snapshot.revision)) {
    return false
  }
  if (row.snapshot.data) {
    parseHolidayDataset(row.snapshot.data, true)
  }
  return true
}

async function holiday(year: number, storage: Store, api: ShellPanelApi | undefined, signal: AbortSignal) {
  let saved: CachedYear | undefined
  try {
    const local = await storage?.get('holiday-year-CN-' + year)
    if (validYear(local, year)) {
      saved = local
    }
  } catch { /* A corrupt optional cache does not block the local calendar. */ }
  if (!api || (saved && Date.now() - saved.fetchedAt < 3600000)) {
    return saved?.snapshot
  }
  try {
    const remote = await api.request<{ data: HolidayYearSnapshot }>(`/calendar/holiday-years/${year}`, {}, { signal })
    const entry = { snapshot: remote.data, fetchedAt: Date.now() }
    if (validYear(entry, year)) {
      return entry.snapshot
    }
  } catch { /* Fall back to the last published local arrangement. */ }
  return saved?.snapshot
}

/**
 * Only a single month of display fields lives in the launcher. Do not retain
 * descriptions, attendees or event contents in the host's global search index.
 */
export async function loadMonth(from: string, to: string, api: ShellPanelApi | undefined, storage: Store, signal: AbortSignal): Promise<MonthAgenda> {
  const month = from.slice(0, 7)
  const year = Number(month.slice(0, 4))
  const years = [year]
  // Notices for the neighbouring year may apply to December and January.
  if (month.endsWith('-12')) {
    years.push(year + 1)
  } else if (month.endsWith('-01')) {
    years.push(year - 1)
  }
  const timezone = new Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai'
  const time = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: timezone })
  const [events, todos, schedules] = await Promise.all([
    api?.request<{ data: { occurrences: CalendarOccurrence[], truncated: boolean } }>(
      '/calendar/occurrences?' + new URLSearchParams({ from, to, timezone }),
      {},
      { signal },
    ).catch(() => undefined),
    api?.request<{ data: CalendarTodo[] }>('/calendar/todos?' + new URLSearchParams({ from, to }), {}, { signal }).catch(() => undefined),
    Promise.all(years.filter((y) => y >= 1900 && y <= 2100).map((y) => holiday(y, storage, api, signal))),
  ])
  signal.throwIfAborted()
  // An older or partially available API may only return one of the two lists.
  // Keep usable rows visible and offer a retry instead of leaving the local view loading.
  const occurrences = events?.data?.occurrences
  const tasks = todos?.data
  const appointments: Appointment[] = []
  const reminders: MonthAgenda['todos'] = []
  let partial = !!api && (!Array.isArray(occurrences) || !Array.isArray(tasks))
  for (const occurrence of Array.isArray(occurrences) ? occurrences : []) {
    // Completed calendar tasks and linked todos are history. A regular event
    // (including a completed meeting) still belongs on the calendar.
    if (occurrence?.completed && occurrence.event?.kind === 'task') {
      continue
    }
    if (typeof occurrence?.event?.id !== 'string' || typeof occurrence.event.title !== 'string' ||
      typeof occurrence.displayDate !== 'string' || typeof occurrence.displayEndDate !== 'string' ||
      (!occurrence.event.allDay && !Number.isFinite(Date.parse(occurrence.startAt)))) {
      partial = true
      continue
    }
    appointments.push({
      id: occurrence.event.id,
      from: occurrence.displayDate,
      to: occurrence.displayEndDate,
      title: occurrence.event.title,
      time: occurrence.event.allDay ? '全天' : time.format(new Date(occurrence.startAt)),
      done: occurrence.completed,
    })
  }
  for (const task of Array.isArray(tasks) ? tasks : []) {
    if (task?.done === true) {
      continue
    }
    if (typeof task?.date !== 'string' || typeof task.title !== 'string') {
      partial = true
      continue
    }
    reminders.push({ date: task.date, title: task.title, time: task.time })
  }
  return {
    month,
    years: schedules.filter((value): value is HolidayYearSnapshot => !!value),
    partial,
    truncated: !!events?.data?.truncated,
    events: appointments,
    todos: reminders,
  }
}
