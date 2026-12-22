import { openNotificationTarget } from '../../../features/notifications/navigation'
import { markNotification, notifications, openNotifications } from '../../../features/notifications/store'
import { chooseFilesReceiver } from '../../app-runtime/incomingShares'
import { identity } from '../../session'
import { cancelTask, currentTaskOwner, openTask, tasks } from '../../tasks/manager'

// Never serialize file bytes, result bodies, input recipes or authorization data into live updates.
export function islandLiveState() {
  const unread = notifications.items.filter((item) => !item.read)
  const toast = unread.find((item) => item.id === notifications.latestDelivery)
  return {
    unread: notifications.unread,
    messages: unread.slice(0, 8).map((item) => ({
      id: item.id,
      title: item.title.slice(0, 90),
      actions: item.actions.slice(0, 3).map((action) => action.label.slice(0, 32)),
    })),
    ...(toast && { notice: { id: toast.id, title: toast.title.slice(0, 90) } }),
    tasks: tasks.rows.filter((row) => row.status !== 'cancelled' && currentTaskOwner(row.owner)).slice(0, 20).map(({ id, title, stage, progress, kind, status, run }) => ({
      id,
      kind,
      title: title.slice(0, 100),
      stage: stage.slice(0, 80),
      progress,
      status,
      retry: !!run && status === 'failed',
    })),
  }
}

export async function islandAction(id: string, method: string) {
  if (method === 'inbox') {
    openNotifications()
    return true
  }
  if (method === 'read' || /^message-[0-2]$/.test(method)) {
    const account = identity.user?.id
    const item = notifications.items.find((item) => item.id === id && !item.read)
    if (!account || !item) {
      return false
    }
    if (method !== 'read') {
      // Resolve the original, validated navigation target in its own account. A native
      // button supplies only the message ID and index, never a URL or navigation payload.
      const action = item.actions[Number(method.at(-1))]
      if (!action || !await openNotificationTarget(action.target, item.kind === 'reminder' ? item.id : undefined) ||
        identity.user?.id !== account) {
        return false
      }
    }
    await markNotification(item.id)
    return identity.user?.id === account
  }
  const row = tasks.rows.find((item) => item.id === id && currentTaskOwner(item.owner))
  if (!row) {
    return false
  }
  if (method === 'retry' && row.status === 'failed' && row.run) {
    tasks.retry(row)
  } else if (method === 'cancel' && (row.status === 'running' || row.status === 'queued')) {
    await cancelTask(row)
  } else if (method === 'result' && row.status === 'completed') {
    await openTask(row)
  } else {
    return false
  }
  return true
}

/**
 * Files come directly from the trusted native drop. The normal scoped chooser remains
 * responsible for receiver registration, permissions, selection, expiry and one-shot access.
 */
export function acceptIslandFiles(body: string) {
  if (body.length > 23 * 1024 * 1024) {
    return false
  }
  const rows = JSON.parse(body) as { name: string, type: string, data: string }[]
  if (!Array.isArray(rows) || !rows.length || rows.length > 10 || rows.some((row) =>
    !row || typeof row.name !== 'string' || !row.name || row.name.length > 512 || /[\\/\0]/.test(row.name) ||
    typeof row.type !== 'string' || row.type.length > 160 || typeof row.data !== 'string')) {
    return false
  }
  const files = rows.map((row) => {
    const raw = atob(row.data)
    const bytes = new Uint8Array(raw.length)
    for (let i = 0; i < raw.length; i++) {
      bytes[i] = raw.charCodeAt(i)
    }
    return new File([bytes], row.name, { type: row.type })
  })
  chooseFilesReceiver(files)
  return true
}
