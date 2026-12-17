import type { AppTimer, ReminderItem } from '@t-box/shared'
import type { ReminderPlan } from './planner'
import { Capacitor } from '@capacitor/core'
import { identity, request } from '@t-box/app-shell-sdk'
import { reactive, ref, watch } from 'vue'
import { getDesktopReminderDevice } from './desktopDevice'
import { ErrorCode } from './error-codes.js'
import { mergeReminderSources, planReminders } from './planner'
import { alertsEnabled, loadNotificationPreferences, saveAlertsEnabled } from './preferences'

export const reminderStatus = reactive({
  state: 'foreground' as 'foreground' | 'prompt' | 'granted' | 'denied' | 'unavailable',
  scheduled: 0,
  truncated: false,
  exact: false,
  error: '',
})
export const dueReminder = ref<ReminderItem | null>(null)
let owner = ''
let items: ReminderItem[] = []
let version = 0
let inflight: Promise<SyncResult> | undefined
let queue = Promise.resolve()
let serverOffset = 0
const planKey = 'tbox.reminders.plan.v2'
const seen = new Set<string>()
const scheduledDesktopReminders = new Map<string, number>()
const native = () => Capacitor.isNativePlatform()
function loadPlan(): ReminderPlan {
  try {
    const p = JSON.parse(localStorage.getItem(planKey) || 'null')
    if (p && typeof p.owner === 'string' && Array.isArray(p.notifications)) {
      return p
    }
  } catch {}
  return { owner: '', notifications: [] }
}
let memoryPlan = loadPlan()
function readPlan() {
  return memoryPlan
}
function storePlan(plan: ReminderPlan) {
  memoryPlan = plan
  try {
    localStorage.setItem(planKey, JSON.stringify(plan))
  } catch {}
}
async function plugin() {
  return (await import('@capacitor/local-notifications')).LocalNotifications
}
async function permission(request = false) {
  const desktopReminderDevice = getDesktopReminderDevice()
  if (desktopReminderDevice) {
    return desktopReminderDevice.permission(request)
  }
  const api = await plugin()
  const { display } = request ? await api.requestPermissions() : await api.checkPermissions()
  return display === 'prompt-with-rationale' ? 'prompt' : display
}
async function cancelAlarms(ids: number[]) {
  const desktopReminderDevice = getDesktopReminderDevice()
  if (desktopReminderDevice) {
    await desktopReminderDevice.cancel(ids)
  } else {
    await (await plugin()).cancel({ notifications: ids.map((id) => ({ id })) })
  }
}
async function clearNative() {
  if (!native() && !getDesktopReminderDevice()) {
    return
  }
  const plan = readPlan()
  if (plan.notifications.length) {
    await cancelAlarms(plan.notifications.map((n) => n.id))
  }
  storePlan({ owner: '', notifications: [] })
}
function serial(run: () => Promise<void>) {
  const result = queue.then(run, run)
  queue = result.catch(() => {})
  return result
}
watch(
  () => identity.user?.id,
  (id, previous) => {
    version++
    owner = id ?? ''
    loadNotificationPreferences(owner)
    inflight = undefined
    items = []
    seen.clear()
    scheduledDesktopReminders.clear()
    dueReminder.value = null
    reminderStatus.scheduled = 0
    reminderStatus.error = ''
    try {
      for (const key of JSON.parse(
        localStorage.getItem(`tbox.reminders.seen:${owner}`) || '[]',
      )) {
        if (typeof key === 'string') {
          seen.add(key)
        }
      }
    } catch {}
    // Preserve this account's pending system alarms on a cold launch, including offline launches.
    if (
      (!id && previous) ||
      (id && readPlan().owner && readPlan().owner !== id)
    ) {
      void serial(clearNative).catch(() => {
        reminderStatus.error = '旧设备提醒取消失败，请检查通知设置'
      })
    }
  },
  { flush: 'sync', immediate: true },
)
export async function enableDeviceReminders() {
  if (!native() && !getDesktopReminderDevice()) {
    reminderStatus.state = 'foreground'
    return syncDeviceReminders(true)
  }
  try {
    reminderStatus.error = ''
    reminderStatus.state = await permission(true)
    if (reminderStatus.state === 'granted') {
      return syncDeviceReminders(true)
    }
  } catch (error) {
    reminderStatus.state = 'unavailable'
    reminderStatus.error =
      error instanceof Error ? error.message : '申请提醒权限失败'
  }
  return { synced: false, state: reminderStatus.state }
}
interface SyncResult {
  synced: boolean
  state: string
  scheduled: number
  truncated: boolean
}
const failed = (state: string): SyncResult => ({
  synced: false,
  state,
  scheduled: 0,
  truncated: false,
})
export async function syncDeviceReminders(force = false): Promise<SyncResult> {
  const desktopReminderDevice = getDesktopReminderDevice()
  if (inflight) {
    if (!force) {
      return inflight
    }
    const uid = identity.user?.id
    await inflight
    if (identity.user?.id !== uid) {
      return failed('account_changed')
    }
    return syncDeviceReminders(true)
  }
  const uid = identity.user?.id
  const revision = version
  if (!uid) {
    return failed('signed_out')
  }
  owner = uid
  const task = (async () => {
    const timezone =
      new Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai'
    const [calendar, time] = await Promise.allSettled([
      request<{
        data: {
          reminders: ReminderItem[]
          serverNow: string
          truncated: boolean
        }
      }>(`/calendar/reminders?timezone=${encodeURIComponent(timezone)}`),
      request<{ data: { timers: AppTimer[], serverNow: string } }>(
        '/time/timers',
      ),
    ])
    if (identity.user?.id !== uid || version !== revision) {
      return failed('account_changed')
    }
    if (calendar.status === 'rejected' && time.status === 'rejected') {
      throw ErrorCode.INTERNAL_REMINDER_SERVICE_UNAVAILABLE()
    }
    const syncError =
      calendar.status === 'rejected' || time.status === 'rejected'
        ? '部分提醒同步失败，已保留上次计划'
        : ''
    const serverNow =
      time.status === 'fulfilled'
        ? time.value.data.serverNow
        : calendar.status === 'fulfilled'
          ? calendar.value.data.serverNow
          : ''
    serverOffset = Date.parse(serverNow) - Date.now()
    const now = Date.now() + serverOffset
    const timers: ReminderItem[] | null =
      time.status === 'fulfilled'
        ? time.value.data.timers
            .filter(
              (t) => t.deadline && ['running', 'completed'].includes(t.status),
            )
            .map((t) => ({
              key: `time:${t.id}:${t.deadline}`,
              title: t.label,
              body: '倒计时已结束',
              at: t.deadline!,
              destination: { appId: 'time', params: { tab: 'timers', timerId: t.id } },
            }))
        : null
    items = mergeReminderSources(
      uid,
      [
        {
          appId: 'calendar',
          items:
            calendar.status === 'fulfilled'
              ? calendar.value.data.reminders
              : null,
        },
        { appId: 'time', items: timers },
      ],
      items,
      readPlan(),
    )
    if (calendar.status === 'fulfilled') {
      reminderStatus.truncated = calendar.value.data.truncated
    }
    if (!native() && !desktopReminderDevice) {
      reminderStatus.state = 'foreground'
      reminderStatus.error = syncError
      return {
        synced: !syncError,
        state: syncError ? 'partial' : 'foreground_only',
        scheduled: 0,
        truncated: reminderStatus.truncated,
      }
    }
    const state = await permission()
    if (identity.user?.id !== uid || version !== revision) {
      return failed('account_changed')
    }
    reminderStatus.state = state
    if (reminderStatus.state !== 'granted') {
      if (desktopReminderDevice) {
        reminderStatus.scheduled = 0
        scheduledDesktopReminders.clear()
      }
      reminderStatus.error = syncError
      return failed('permission_required')
    }
    await serial(async () => {
      if (identity.user?.id !== uid || version !== revision) {
        return
      }
      const pending = desktopReminderDevice
        ? await desktopReminderDevice.pending()
        : (await (await plugin()).getPending()).notifications.map((n) => n.id)
      const diff = planReminders(
        uid,
        items.filter((item) => alertsEnabled(item.destination.appId)),
        readPlan(),
        pending,
        now,
      )
      if (diff.cancel.length) {
        await cancelAlarms(diff.cancel)
      }
      // Persist before scheduling so partial failures remain recoverable on the next refresh.
      storePlan(diff.plan)
      if (diff.schedule.length) {
        if (desktopReminderDevice) {
          await desktopReminderDevice.schedule(diff.schedule, uid, serverOffset)
        } else {
          await (await plugin()).schedule({
            notifications: diff.schedule.map((n) => ({
              id: n.id,
              title: n.title,
              body: n.body,
              schedule: { at: new Date(Date.parse(n.at) - serverOffset) },
              extra: { owner: uid, key: n.key, destination: n.destination },
            })),
          })
        }
      }
      if (identity.user?.id !== uid || version !== revision) {
        await clearNative()
        return
      }
      if (desktopReminderDevice) {
        for (const [key, at] of scheduledDesktopReminders) {
          if (at > now || now - at >= 10 * 60000) {
            scheduledDesktopReminders.delete(key)
          }
        }
        for (const item of diff.plan.notifications) {
          scheduledDesktopReminders.set(item.key, Date.parse(item.at))
        }
      }
      reminderStatus.scheduled = diff.plan.notifications.length
      reminderStatus.truncated ||= diff.truncated
      reminderStatus.error = syncError
      if (Capacitor.getPlatform() === 'android') {
        try {
          reminderStatus.exact =
            (await (await plugin()).checkExactNotificationSetting()).exact_alarm ===
            'granted'
        } catch {
          reminderStatus.exact = false
        }
      }
    })
    if (identity.user?.id !== uid || version !== revision) {
      return failed('account_changed')
    }
    return {
      synced: !syncError,
      state: syncError ? 'partial' : reminderStatus.state,
      scheduled: reminderStatus.scheduled,
      truncated: reminderStatus.truncated,
    }
  })().catch((error) => {
    if (identity.user?.id === uid) {
      reminderStatus.error =
        error instanceof Error ? error.message : '提醒同步失败'
    }
    return failed('sync_failed')
  })
  inflight = task
  try {
    return await task
  } finally {
    if (inflight === task) {
      inflight = undefined
    }
  }
}
export async function changeAlerts(appId: string, enabled: boolean) {
  const uid = identity.user?.id
  if (!uid || !saveAlertsEnabled(uid, appId, enabled)) {
    return
  }
  if (enabled) {
    await syncDeviceReminders(true)
    return
  }
  if (dueReminder.value?.destination.appId === appId) {
    dueReminder.value = null
  }
  // Cancel queued alarms even when a source is offline. Never touch another owner's plan.
  await serial(async () => {
    const plan = readPlan()
    if (identity.user?.id !== uid || plan.owner !== uid || alertsEnabled(appId)) {
      return
    }
    const removed = plan.notifications.filter((item) => item.destination.appId === appId)
    if (removed.length && (native() || getDesktopReminderDevice())) {
      await cancelAlarms(removed.map((item) => item.id))
      for (const item of removed) {
        scheduledDesktopReminders.delete(item.key)
      }
      const remaining = plan.notifications.filter((item) => item.destination.appId !== appId)
      storePlan({ owner: uid, notifications: remaining })
      reminderStatus.scheduled = remaining.length
    }
  })
}
export function checkDueReminders() {
  const now = Date.now() + serverOffset
  if (!owner || owner !== identity.user?.id) {
    return
  }
  for (const item of items) {
    const at = Date.parse(item.at)
    if (at <= now && now - at < 10 * 60000 && !seen.has(item.key)) {
      seen.add(item.key)
      if (alertsEnabled(item.destination.appId) && (reminderStatus.state !== 'granted' || scheduledDesktopReminders.get(item.key) !== at)) {
        dueReminder.value = item
      }
    }
  }
  try {
    localStorage.setItem(
      `tbox.reminders.seen:${owner}`,
      JSON.stringify([...seen].slice(-100)),
    )
  } catch {}
}
export function markDeviceReminderSeen(key: string) {
  seen.add(key)
  if (dueReminder.value?.key === key) {
    dueReminder.value = null
  }
}
export function validateSyncArguments(value: unknown) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length
  ) {
    throw ErrorCode.INTERNAL_INVALID_REMINDER_PLAN()
  }
  return syncDeviceReminders(true)
}
export async function requestExactAlarms() {
  if (!native() || Capacitor.getPlatform() !== 'android') {
    return
  }
  await (await plugin()).changeExactNotificationSetting()
}
