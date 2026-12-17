import type { Ref } from 'vue'
import type { WindowBounds } from './geometry'
import type { AppWindow } from './windowWorkspace'
import { ref, watch } from 'vue'
import { windowStatusColors } from '../../statusBar'
import { hasWindowBar } from '../../viewport'
import { moveWindowBounds, resizeWindow, windowBounds } from './geometry'

export function useWindowInteractions(windowPlane: Readonly<Ref<HTMLElement | null>>, visibleWindows: () => ReadonlySet<number>) {
  const space = ref({ width: 0, height: 0 })
  watch(windowPlane, (plane, _, cleanup) => {
    if (!plane) {
      return
    }
    const measure = () => {
      space.value = { width: plane.clientWidth, height: plane.clientHeight }
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(plane)
    cleanup(() => observer.disconnect())
  }, { flush: 'post' })
  function windowStyle(item: AppWindow) {
    const status = { '--tbox-status-background': windowStatusColors.get(item.key) }
    if (!hasWindowBar.value) {
      return status
    }
    const { x, y, width, height } = windowBounds(item, space.value)
    return { ...status, left: x + 'px', top: y + 'px', width: width + 'px', height: height + 'px', zIndex: item.order }
  }
  const dragging = ref(false)
  let drag: { pointerId: number, windowId: number, x: number, y: number, bounds: WindowBounds, edge: string } | undefined
  watch([hasWindowBar, visibleWindows], ([desktop, visible]) => {
    if (drag && (!desktop || !visible.has(drag.windowId))) {
      dragging.value = false
      drag = undefined
    }
  })
  function startDrag(event: PointerEvent, item: AppWindow, edge = '') {
    if (drag || item.layout !== 'normal' || event.button !== 0 || (event.target as Element).closest('button')) {
      return
    }
    const target = event.currentTarget as HTMLElement
    drag = { pointerId: event.pointerId, windowId: item.id, x: event.clientX, y: event.clientY, bounds: windowBounds(item, space.value), edge }
    target.setPointerCapture(event.pointerId)
    dragging.value = true
  }
  function moveWindow(event: PointerEvent, item: AppWindow) {
    if (drag?.pointerId !== event.pointerId || drag.windowId !== item.id || item.layout !== 'normal') {
      return
    }
    const dx = event.clientX - drag.x
    const dy = event.clientY - drag.y
    const bounds = drag.bounds
    item.placedIn = space.value
    item.normal = drag.edge
      ? resizeWindow(bounds, space.value, drag.edge, dx, dy)
      : moveWindowBounds({ ...bounds, x: bounds.x + dx, y: bounds.y + dy }, space.value)
  }
  function endDrag(event: PointerEvent, item: AppWindow) {
    if (drag?.pointerId !== event.pointerId || drag.windowId !== item.id) {
      return
    }
    const plane = windowPlane.value?.getBoundingClientRect()
    if (!drag.edge && plane && event.type === 'pointerup' && Math.abs(event.clientX - drag.x) > 12) {
      if (event.clientX >= plane.left && event.clientX <= plane.left + 16) {
        item.layout = 'left'
      } else if (event.clientX <= plane.right && event.clientX >= plane.right - 16) {
        item.layout = 'right'
      }
    }
    drag = undefined
    dragging.value = false
  }
  function toggleMaximize(item: AppWindow) {
    item.layout = item.layout === 'normal' ? 'maximized' : 'normal'
  }
  return { dragging, windowStyle, startDrag, moveWindow, endDrag, toggleMaximize }
}
