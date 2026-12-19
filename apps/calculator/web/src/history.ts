import type { AppClient } from '@t-box/app-sdk'
import type { CalculationHistory } from '@t-box/calculator-contracts'
import { calculationHistory, historyKey, historyLimit } from '@t-box/calculator-contracts'
import { runtime } from './runtime'

const key = (id: string) => `tbox.calculator.history.v1:${id}`
let writer: ((history: CalculationHistory[]) => void) | undefined

export function loadHistory(id: string): CalculationHistory[] {
  try {
    return calculationHistory(runtime.initialHistory ?? JSON.parse(localStorage.getItem(key(id)) || '[]'))
  } catch {
    return []
  }
}
function local(id: string, history: CalculationHistory[]) {
  runtime.initialHistory = history
  try {
    localStorage.setItem(key(id), JSON.stringify(history))
  } catch { /* An opaque-origin frame relies on the SDK instead. */ }
}

/** An empty list is an explicit clear. Only the new record goes across the bridge. */
export function saveHistory(id: string, history: CalculationHistory[]) {
  runtime.historyRevision++
  local(id, history)
  writer?.(history)
}

/** A slow bridge reply cannot restore records that the user has just cleared or replaced. */
export function restoreHistory(id: string, value: unknown, revision: number) {
  if (runtime.subject === id && runtime.historyRevision === revision) {
    runtime.initialHistory = value
  }
}

export function connectHistory(client: AppClient, atomic: boolean) {
  const id = runtime.subject
  const storage = client.storage
  let active = true
  let sequence = 0
  let pending = 0
  let queue = Promise.resolve()
  async function refresh() {
    const ticket = ++sequence
    const revision = runtime.historyRevision
    if (pending || !active) {
      return
    }
    try {
      const value = await storage.get(historyKey)
      if (active && ticket === sequence && runtime.subject === id && !pending && runtime.historyRevision === revision && value !== null) {
        local(id, calculationHistory(value))
      }
    } catch { /* Storage is optional. Keep the last visible snapshot. */ }
  }
  writer = (history) => {
    const first = history[0]
    pending++
    queue = queue.then(async () => {
      if (!active || runtime.subject !== id) {
        return
      }
      if (first && atomic) {
        await storage.prepend(historyKey, first, historyLimit)
      } else {
        await storage.set(historyKey, history)
      }
      if (active) {
        runtime.historyWarning = false
      }
    }).catch(() => {
      if (active) {
        runtime.historyWarning = true
      }
    }).finally(() => {
      pending--
      if (!pending && !runtime.historyWarning) {
        void refresh()
      }
    })
  }
  const stop = storage.onChange((name) => {
    if (name === historyKey) {
      void refresh()
    }
  })
  const onFocus = () => void refresh()
  window.addEventListener('focus', onFocus)
  client.runtime.onClose(() => {
    active = false
    writer = undefined
    stop()
    window.removeEventListener('focus', onFocus)
  })
  void refresh()
}
