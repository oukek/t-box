import type { ApplicationBridgeEvent, ApplicationSystemState } from '@t-box/app-contracts'
import type { AppTransport } from './index.js'
import type { WorkspaceState } from './workspace.js'
import { createApplicationRequestId } from '@t-box/app-contracts'
import { SdkErrorCode } from './error-codes.js'

export interface SystemEvents extends ApplicationSystemState {
  permissions: 'changed'
  account: 'changed'
}
type Topic = keyof SystemEvents
const fields = ['network', 'lifecycle', 'theme', 'language'] as const
type Listener = (value: never) => void
interface Entry {
  stop(): void
  deliver(value: SystemEvents[Topic]): void
}

/** One live observation per client. A late snapshot cannot revive a previous session. */
export function createSystemEvents(call: AppTransport['call'], report: (callback: () => void) => void) {
  const listeners = new Map<Topic, Map<Listener, Entry>>()
  let observation = ''
  let current: Partial<ApplicationSystemState> | undefined
  let legacy = false
  let ended = false

  function publish(topic: Topic, value: SystemEvents[Topic]) {
    const group = listeners.get(topic)
    if (group) {
      for (const entry of [...group.values()]) {
        entry.deliver(value)
      }
    }
  }
  function update(id: string, state: Partial<ApplicationSystemState>) {
    if (!id || id !== observation || !state) {
      return
    }
    current = state
    for (const field of fields) {
      const value = state[field]
      if (id === observation && value !== undefined) {
        publish(field, value)
      }
    }
  }
  function observe() {
    const id = createApplicationRequestId()
    observation = id
    legacy = false
    void call<ApplicationSystemState>('system.observe', { id, enabled: true }).then((initial) => {
      if (!current) {
        update(id, initial)
      }
    }).catch(() => {
      if (observation !== id) {
        return
      }
      legacy = true
      void call<WorkspaceState>('workspace.state', {}).then((state) => {
        if (!current && state) {
          update(id, { network: state.network, lifecycle: state.visibility })
        }
      }).catch(() => {})
    })
  }
  function subscribe<K extends Topic>(topic: K, listener: (value: SystemEvents[K]) => void) {
    if (ended) {
      throw SdkErrorCode.APP_CLOSED()
    }
    if (typeof listener !== 'function' || ![...fields, 'account', 'permissions'].includes(topic)) {
      throw SdkErrorCode.INVALID_ARGUMENTS()
    }
    const group = listeners.get(topic) ?? new Map<Listener, Entry>()
    const existing = group.get(listener)
    if (existing) {
      return existing.stop
    }
    const stateful = topic !== 'account' && topic !== 'permissions'
    let previous: SystemEvents[Topic] | undefined
    const entry: Entry = {
      deliver(value) {
        if (group.get(listener) !== entry || (stateful && value === previous)) {
          return
        }
        previous = value
        report(() => listener(value as SystemEvents[K]))
      },
      stop() {
        if (group.get(listener) !== entry) {
          return
        }
        group.delete(listener)
        if (!group.size) {
          listeners.delete(topic)
        }
        if (observation && !fields.some((field) => listeners.has(field))) {
          const id = observation
          observation = ''
          current = undefined
          if (!legacy) {
            void call('system.observe', { id, enabled: false }).catch(() => {})
          }
        }
      },
    }
    group.set(listener, entry)
    listeners.set(topic, group)
    if (stateful && !observation) {
      observe()
    } else if (stateful && current) {
      queueMicrotask(() => {
        const value = current?.[topic as keyof ApplicationSystemState]
        if (value !== undefined) {
          entry.deliver(value)
        }
      })
    }
    return entry.stop
  }
  function clear() {
    observation = ''
    current = undefined
    for (const group of listeners.values()) {
      group.clear()
    }
    listeners.clear()
  }
  function receive(event: ApplicationBridgeEvent) {
    if (event.name === 'runtime.system') {
      const { id, state } = event.data as { id: string, state: ApplicationSystemState }
      update(id, state)
    } else if (event.name === 'device.permissions.changed') {
      publish('permissions', 'changed')
    } else if (event.name === 'auth.changed') {
      publish('account', 'changed')
      clear()
    } else if (event.name === 'runtime.state' && legacy) {
      const { network, visibility } = event.data as WorkspaceState
      update(observation, { network, lifecycle: visibility })
    }
  }
  return { subscribe, receive, dispose() {
    ended = true
    clear()
  } }
}
