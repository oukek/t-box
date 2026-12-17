import type { Component, ComponentPublicInstance, ShallowRef } from 'vue'
import type { DialogOptions } from './types'
import { shallowReactive } from 'vue'

type Listener = (...args: never[]) => unknown

export interface DialogQueue {
  dialogs: ShallowRef<XlosDialogRuntime[]>
  active: boolean
}

const instances = new Map<string, XlosDialogRuntime>()
let sequence = 0

export function getXlosDialogInstance(uuid: string) {
  return instances.get(uuid)
}

export class XlosDialogRuntime {
  readonly state = shallowReactive({
    uuid: 'tbox-dialog-' + ++sequence,
    name: '',
    props: shallowReactive<Record<string, unknown>>({}),
    opts: {} as DialogOptions,
    isShowing: false,
  })

  readonly listeners = shallowReactive(new Map<string, Set<Listener>>())
  el: Element | ComponentPublicInstance | null = null
  private mounted = false
  private opening?: Promise<void>
  private resolveOpen?: () => void
  private closing?: Promise<void>
  private resolveClose?: () => void
  private guard?: () => boolean | void | Promise<boolean | void>

  constructor(
    private queue: DialogQueue,
    private isOwnerAlive: () => boolean,
    readonly name: string,
    readonly component: Component,
    private defaults: DialogOptions,
    readonly single: boolean,
    private onRemoved: () => void,
    private onOpened: () => void,
  ) {
    this.state.name = name
  }

  on<Args extends unknown[]>(event: string, listener: (...args: Args) => unknown) {
    const handlers = this.listeners.get(event) ?? new Set<Listener>()
    handlers.add(listener)
    this.listeners.set(event, handlers)
    return this
  }

  off<Args extends unknown[]>(event: string, listener?: (...args: Args) => unknown) {
    if (listener) {
      this.listeners.get(event)?.delete(listener)
    } else {
      this.listeners.delete(event)
    }
    return this
  }

  emit(event: string, ...args: unknown[]) {
    for (const listener of [...(this.listeners.get(event) ?? [])]) {
      listener(...args as never[])
    }
    return this
  }

  beforeClose(guard: () => boolean | void | Promise<boolean | void>) {
    this.guard = guard
    return this
  }

  show(props?: Record<string, unknown>, opts?: DialogOptions): Promise<void> {
    if (!this.queue.active || !this.isOwnerAlive()) {
      return Promise.resolve()
    }
    if (this.closing) {
      return this.closing.then(() => this.show(props, opts))
    }
    const existing = this.single && this.queue.dialogs.value.find((dialog) => dialog !== this && dialog.single && dialog.name === this.name)
    if (existing) {
      return existing.show(props, opts)
    }
    Object.assign(this.state.props, this.defaults.props, props, opts?.props)
    this.state.opts = { ...this.defaults, ...opts }
    if (this.opening) {
      return this.opening
    }
    this.opening = new Promise((resolve) => {
      this.resolveOpen = resolve
    })
    this.state.isShowing = true
    instances.set(this.state.uuid, this)
    this.queue.dialogs.value = [...this.queue.dialogs.value, this]
    this.onOpened()
    return this.opening
  }

  setElement(node: Element | ComponentPublicInstance | null) {
    this.el = node
  }

  mount() {
    this.mounted = true
  }

  opened() {
    this.resolveOpen?.()
    this.resolveOpen = undefined
  }

  close(): Promise<void> {
    if (this.closing) {
      return this.closing
    }
    if (!this.state.isShowing) {
      return Promise.resolve()
    }
    const opening = this.opening
    this.closing = Promise.resolve().then(async () => {
      const blocked = await this.guard?.()
      if (this.opening !== opening) {
        return
      }
      if (blocked) {
        this.closing = undefined
        return
      }
      if (!this.state.isShowing) {
        return
      }
      this.state.isShowing = false
      if (!this.mounted) {
        this.finish()
        return
      }
      await new Promise<void>((resolve) => {
        this.resolveClose = resolve
      })
    }).catch((error: unknown) => {
      if (this.opening === opening) {
        this.closing = undefined
      }
      throw error
    })
    return this.closing
  }

  finish() {
    if (!this.state.isShowing) {
      this.remove(true)
    }
  }

  cancel() {
    this.state.isShowing = false
    this.remove(false)
  }

  private remove(notify: boolean) {
    if (!this.opening) {
      return
    }
    const closeListeners = [...(this.listeners.get('close') ?? [])]
    this.listeners.clear()
    this.queue.dialogs.value = this.queue.dialogs.value.filter((dialog) => dialog !== this)
    instances.delete(this.state.uuid)
    this.opened()
    this.resolveClose?.()
    this.resolveClose = undefined
    this.opening = undefined
    this.closing = undefined
    this.mounted = false
    this.el = null
    this.onRemoved()
    if (notify) {
      closeListeners.forEach((listener) => listener())
    }
  }
}

export type DialogViewRuntime = Pick<XlosDialogRuntime, 'component' | 'state' | 'listeners' | 'setElement' | 'close' | 'mount' | 'opened' | 'finish'> & {
  emit(event: string, ...args: unknown[]): void
}
