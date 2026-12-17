import type { Component } from 'vue'
import { onScopeDispose, shallowReadonly, shallowRef } from 'vue'

interface ContextMenuLabel {
  label: string
  icon?: string | Component
  disabled?: boolean
  danger?: boolean
  checked?: boolean
}

export interface ContextMenuAction extends ContextMenuLabel {
  action: () => void | Promise<void>
  children?: never
  divided?: never
}

export type ContextMenuItem = ContextMenuAction | { divided: true } | (ContextMenuLabel & {
  children: readonly (ContextMenuAction | { divided: true })[]
  action?: never
  divided?: never
})

export type ContextMenuContext =
  | { type: 'desktop' | 'empty' } |
  { type: 'shortcut' | 'dock' | 'app', data: { appId: string } }

export interface ContextMenuProvider {
  id: string
  order?: number
  getItems: (context: ContextMenuContext) => readonly ContextMenuItem[]
}

interface OpenMenu {
  x: number
  y: number
  items: readonly ContextMenuItem[]
  trigger: HTMLElement | null
}

const current = shallowRef<OpenMenu>()
const providers = new Map<string, ContextMenuProvider>()

export function registerContextMenuProvider(provider: ContextMenuProvider) {
  providers.set(provider.id, provider)
  return () => {
    if (providers.get(provider.id) === provider) {
      unregisterContextMenuProvider(provider.id)
    }
  }
}

export function unregisterContextMenuProvider(id: string) {
  providers.delete(id)
}

export function useContextMenuProvider(provider: ContextMenuProvider) {
  onScopeDispose(registerContextMenuProvider(provider))
}

export function normalizeMenuItems<T extends ContextMenuItem>(items: readonly T[]): T[] {
  const result: T[] = []
  for (const item of items) {
    if (!item.divided || (result.length && !result.at(-1)?.divided)) {
      result.push(item)
    }
  }
  if (result.at(-1)?.divided) {
    result.pop()
  }
  return result
}

export function menuPosition(x: number, y: number, width: number, height: number, viewportWidth: number, viewportHeight: number) {
  const padding = 10
  return {
    left: `${Math.max(padding, x + width > viewportWidth - padding ? x - width : x)}px`,
    top: `${Math.max(padding, y + height > viewportHeight - padding ? y - height : y)}px`,
  }
}

function showMenu(event: MouseEvent | KeyboardEvent, items: readonly ContextMenuItem[], context?: ContextMenuContext) {
  const combined = [...items]
  if (context) {
    const ordered = [...providers.values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    for (const provider of ordered) {
      const contribution = provider.getItems(context)
      if (contribution.length) {
        combined.push({ divided: true }, ...contribution)
      }
    }
  }
  const entries = normalizeMenuItems(combined)
  if (!entries.length) {
    return
  }
  event.preventDefault()
  event.stopPropagation()
  const trigger = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  const rect = trigger?.getBoundingClientRect()
  const point = 'clientX' in event && (event.clientX || event.clientY)
    ? { x: event.clientX, y: event.clientY }
    : { x: rect?.left ?? 0, y: rect?.bottom ?? 0 }
  current.value = { ...point, trigger, items: entries }
}

function closeMenu(restoreFocus = false) {
  const trigger = current.value?.trigger
  current.value = undefined
  if (restoreFocus && trigger?.isConnected) {
    trigger.focus({ preventScroll: true })
  }
}

export function useContextMenu() {
  return { state: shallowReadonly(current), showMenu, closeMenu }
}
