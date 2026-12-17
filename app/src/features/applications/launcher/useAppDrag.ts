import type { Ref } from 'vue'
import { moveDesktopApp } from '@t-box/shared'
import { onScopeDispose, reactive } from 'vue'

interface DragSlot {
  appId: string
  left: number
  top: number
  right: number
  bottom: number
}

function targetSlot(slots: DragSlot[], grid: HTMLElement, event: PointerEvent) {
  const bounds = grid.getBoundingClientRect()
  const shelf = grid.closest('.desktop-shelf')?.getBoundingClientRect()
  if (shelf && (event.clientX < shelf.left || event.clientX >= shelf.right || event.clientY < shelf.top || event.clientY >= shelf.bottom)) {
    return
  }
  const x = event.clientX - bounds.left
  const y = event.clientY - bounds.top
  if (x < 0 || x >= bounds.width || y < 0 || y >= bounds.height) {
    return
  }
  let target: string | undefined
  let distance = Infinity
  for (const slot of slots) {
    const dx = Math.max(slot.left - x, 0, x - slot.right)
    const dy = Math.max(slot.top - y, 0, y - slot.bottom)
    const next = dx ** 2 + dy ** 2
    if (next < distance) {
      target = slot.appId
      distance = next
    }
  }
  return target
}

export function useAppDrag(
  order: Ref<string[]>,
  editing: Ref<boolean>,
  canEdit: () => boolean,
  commit: (ids: string[]) => void,
  directMouse: () => boolean = () => false,
) {
  const drag = reactive({ appId: '', x: 0, y: 0, valid: false })
  let press:
    | { id: number, appId: string, x: number, y: number, capture: HTMLElement, held: boolean, direct: boolean } |
    undefined
  let hold: ReturnType<typeof setTimeout> | undefined
  let before: string[] = []
  let slots: DragSlot[] = []
  let previewTarget: string | undefined
  let changed = false
  let blockedUntil = 0

  const reset = () => {
    clearTimeout(hold)
    const previous = press
    press = undefined
    drag.appId = ''
    drag.valid = false
    if (previous?.held) {
      blockedUntil = performance.now() + 500
    }
    if (previous?.capture.hasPointerCapture(previous.id)) {
      previous.capture.releasePointerCapture(previous.id)
    }
  }
  const start = (event: PointerEvent, appId: string) => {
    if (event.button !== 0 || event.isPrimary === false || press || !canEdit()) {
      return
    }
    const capture = (event.currentTarget as HTMLElement).closest<HTMLElement>('.desktop-grid')
    if (!capture) {
      return
    }
    const direct = event.pointerType === 'mouse' && directMouse()
    press = { id: event.pointerId, appId, x: event.clientX, y: event.clientY, capture, held: false, direct }
    before = [...order.value]
    slots = []
    previewTarget = undefined
    changed = false
    if (!editing.value && !direct) {
      hold = setTimeout(() => {
        if (!press || !canEdit()) {
          reset()
          return
        }
        editing.value = true
        press.held = true
        blockedUntil = Number.POSITIVE_INFINITY
        press.capture.setPointerCapture(press.id)
      }, 450)
    }
  }
  const preview = (event: PointerEvent) => {
    const active = press!
    const target = targetSlot(slots, active.capture, event)
    if (target === previewTarget) {
      return
    }
    previewTarget = target
    drag.valid = !!target
    changed = !!target && target !== active.appId
    order.value = target ? moveDesktopApp(before, active.appId, target) : [...before]
  }
  const move = (event: PointerEvent) => {
    if (!press || press.id !== event.pointerId) {
      return
    }
    if (!drag.appId) {
      if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < 7) {
        return
      }
      clearTimeout(hold)
      if (!canEdit() || (!editing.value && !press.direct)) {
        reset()
        return
      }
      // Pointer capture stays on the grid while Vue moves the keyed icon nodes.
      press.capture.setPointerCapture(event.pointerId)
      const grid = press.capture.getBoundingClientRect()
      slots = [...press.capture.querySelectorAll<HTMLElement>('[data-app-id]')].map((cell) => {
        const rect = cell.getBoundingClientRect()
        return { appId: cell.dataset.appId!, left: rect.left - grid.left, top: rect.top - grid.top, right: rect.right - grid.left, bottom: rect.bottom - grid.top }
      })
      drag.appId = press.appId
    }
    event.preventDefault()
    drag.x = event.clientX
    drag.y = event.clientY
    preview(event)
  }
  const end = (event: PointerEvent) => {
    if (!press || press.id !== event.pointerId) {
      return
    }
    if (drag.appId) {
      preview(event)
      blockedUntil = performance.now() + 500
      if (changed) {
        commit([...order.value])
      }
    }
    reset()
  }
  const cancel = () => {
    if (drag.appId) {
      order.value = [...before]
      blockedUntil = performance.now() + 500
    }
    reset()
  }
  const consumeClick = () => performance.now() < blockedUntil
  const lost = (event: PointerEvent) => {
    if (press && event.pointerId === press.id && event.target === press.capture) {
      cancel()
    }
  }
  const leave = () => {
    if (!editing.value && !drag.appId) {
      reset()
    }
  }
  const touchMove = (event: TouchEvent) => {
    if (editing.value && press && event.cancelable) {
      event.preventDefault()
    }
  }
  onScopeDispose(reset)
  return { drag, start, move, end, cancel, lost, leave, touchMove, consumeClick }
}
