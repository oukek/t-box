import type { TaskRow } from './queue'
import { SdkErrorCode } from '@t-box/app-sdk'
import { journal } from './journal'

// IDB is shared across browser tabs. Serialize execution, not merely the
// final write, and reject a stale snapshot after another tab has finished.
export async function exclusiveTask(row: TaskRow, execute: () => Promise<void>) {
  if (!navigator.locks) {
    if (row.restored && !window.Capacitor?.isNativePlatform?.() && !window.__TBOX_DESKTOP_KEY__) {
      throw SdkErrorCode.DEVICE_BUSY('当前环境不能安全恢复共享任务')
    }
    await execute()
    return true
  }
  return navigator.locks.request('tbox.task.' + row.id, { ifAvailable: true }, async (lock) => {
    if (!lock) {
      return false
    }
    if (row.restored || row.persisted) {
      const current = await journal.get(row.id)
      if (!current || current.status === 'completed' || current.status === 'cancelled' || (current.status === 'failed' && !row.manualRetry)) {
        return false
      }
    }
    await execute()
    return true
  })
}
