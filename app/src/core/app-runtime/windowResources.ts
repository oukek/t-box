import type { InjectionKey } from 'vue'
import { watch } from 'vue'

export const windowVisibleKey: InjectionKey<() => boolean> = Symbol('window visible')

export interface ResourceClient {
  sleep(value: boolean): void
  canRelease?(): Promise<boolean>
}

interface Resident {
  hiddenSince: number
  budget: number
  suspend(): void
  release(pressure: boolean): Promise<void>
}

const residents = new Set<Resident>()
const grace = 15_000
let trimming = false

function overBudget() {
  const all = Array.from(residents)
  return all.filter((entry) => entry.hiddenSince).length > Math.min(...all.map((entry) => entry.budget))
}

// Browsers may never report pressure. Limit the number of dormant frames
// even there, without counting visible windows against the budget.
async function trim(pressure: boolean) {
  const hidden = Array.from(residents).filter((item) => item.hiddenSince).sort((a, b) => a.hiddenSince - b.hiddenSince)
  if (pressure) {
    for (const item of hidden) {
      item.suspend()
    }
    await Promise.all(hidden.map((item) => item.release(true)))
    return
  }
  // Deadlines often coincide after a workspace switch. Only one budget
  // pass may negotiate releases at a time. Pressure bypasses this queue.
  if (trimming || !overBudget()) {
    return
  }
  trimming = true
  try {
    for (const item of hidden) {
      if (!overBudget()) {
        break
      }
      await item.release(false)
    }
  } finally {
    trimming = false
  }
}

function pressure() {
  void trim(true)
}

export function scheduleWindow(visible: () => boolean, client: ResourceClient, discard: () => void, budget = 3, independent = false) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let sleeping = false
  let revision = 0
  let checking = false
  const resident: Resident = {
    hiddenSince: 0,
    budget,
    suspend() {
      if (!sleeping && residents.has(resident)) {
        sleeping = true
        client.sleep(true)
      }
    },
    async release(urgent) {
      if (!residents.has(resident) || !sleeping || checking || visible() || !client.canRelease) {
        return
      }
      const ticket = revision
      checking = true
      try {
        if (await client.canRelease() && ticket === revision && sleeping && !visible() && (urgent || overBudget())) {
          stop()
          discard()
        }
      } catch {
        // Disconnected or unresponsive windows must never be assumed clean.
      } finally {
        checking = false
      }
    },
  }
  if (!residents.size) {
    window.addEventListener('ark-memory-pressure', pressure)
  }
  residents.add(resident)
  function refresh() {
    revision++
    clearTimeout(timer)
    resident.hiddenSince = visible() ? 0 : resident.hiddenSince || Date.now()
    if (document.hidden && !independent) {
      resident.suspend()
    } else if (!visible()) {
      timer = setTimeout(() => {
        resident.suspend()
        void trim(false)
      }, grace)
    } else if (sleeping) {
      sleeping = false
      client.sleep(false)
    }
  }
  const unwatch = watch(visible, refresh, { immediate: true, flush: 'sync' })
  document.addEventListener('visibilitychange', refresh)
  function stop() {
    revision++
    clearTimeout(timer)
    unwatch()
    document.removeEventListener('visibilitychange', refresh)
    residents.delete(resident)
    if (!residents.size) {
      window.removeEventListener('ark-memory-pressure', pressure)
    }
  }
  return stop
}
