import { ref } from 'vue'
import { bridge } from '../desktop/quick/panel'

interface Policy { enabled: boolean, idle: boolean }
export const automaticUpdates = ref<boolean>()
export const savingUpdatePreference = ref(false)

async function policy(enabled?: boolean) {
  const result = await bridge?.postMessage<Policy>({ method: 'automaticUpdates', ...(enabled !== undefined && { enabled }) })
  if (typeof result?.enabled !== 'boolean' || typeof result.idle !== 'boolean') {
    return
  }
  return result
}

export async function loadAutomaticUpdates() {
  // Older cores keep their existing foreground-only workflow.
  automaticUpdates.value = (await policy().catch(() => undefined))?.enabled
}

export async function setAutomaticUpdates(enabled: boolean) {
  if (savingUpdatePreference.value) {
    return false
  }
  savingUpdatePreference.value = true
  try {
    const result = await policy(enabled)
    if (result?.enabled !== enabled) {
      return false
    }
    automaticUpdates.value = enabled
    return true
  } catch {
    return false
  } finally {
    savingUpdatePreference.value = false
  }
}

export async function automaticUpdateReady() {
  if (!automaticUpdates.value || !(await policy())?.idle) {
    return false
  }
  const { tasks } = await import('../tasks/manager')
  return !tasks.rows.some((row) => !row.server && (row.status === 'running' || row.status === 'queued'))
}
