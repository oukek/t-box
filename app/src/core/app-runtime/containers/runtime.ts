import type { FrameObserver } from '../frameHealth'
import type { ResourceClient } from '../windowResources'
import { observeFrame } from '../frameHealth'
import { scheduleWindow } from '../windowResources'

// A container is single-use. Neither endpoint nor renderer supplies the host's
// app/window identity. Reopening a window always allocates a new endpoint.
export interface RuntimeContainer {
  readonly embedded: boolean
  readonly documentCommitted?: Promise<void>
  focus(): void
  transport: RuntimeTransport
}

export interface RuntimeTransport {
  start(handshake: object, receive: (message: unknown) => void, lost: () => void): void
  send(message: object): void
  close(retire: boolean): void
}

export interface RuntimeObserver extends FrameObserver {
  budget?: number
  discarded(): void
}

export function runtimeLifetime(endpoint: RuntimeTransport, observer?: RuntimeObserver) {
  let phase: 'starting' | 'running' | 'sleeping' | 'closed' = 'starting'
  let health: ReturnType<typeof observeFrame> | undefined
  let unschedule: (() => void) | undefined
  return {
    get phase() {
      return phase
    },
    ready(heartbeat: boolean, resources?: ResourceClient) {
      if (phase !== 'starting') {
        return
      }
      phase = 'running'
      if (!observer) {
        return
      }
      if (heartbeat) {
        health = observeFrame(observer, (id) => endpoint.send({ type: 'probe', id }))
      }
      if (resources) {
        unschedule = scheduleWindow(observer.visible, {
          ...resources,
          sleep(value) {
            phase = value ? 'sleeping' : 'running'
            resources.sleep(value)
          },
        }, observer.discarded, observer.budget, observer.independent)
      }
    },
    alive(id: unknown) {
      health?.alive(id)
    },
    stop() {
      phase = 'closed'
      health?.stop()
      unschedule?.()
    },
  }
}
