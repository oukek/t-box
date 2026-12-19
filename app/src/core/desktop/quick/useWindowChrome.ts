import { watch } from 'vue'
import { bridge } from './panel'

/** Reserve native controls only after the installed core acknowledges support. */
export function useWindowChrome(topbar: () => HTMLElement | null | undefined) {
  watch(topbar, (bar, _, cleanup) => {
    if (!bar || !bridge) {
      void bridge?.postMessage({ method: 'chrome' }).catch(() => {})
      return
    }
    const leading = bar.querySelector('.desktop-topbar__identity')
    const trailing = bar.querySelector('.desktop-topbar__actions')
    if (!leading || !trailing) {
      return
    }
    let active = true
    const update = () => {
      const rect = bar.getBoundingClientRect()
      const layout = {
        method: 'chrome',
        width: window.innerWidth,
        height: rect.bottom,
        start: leading.getBoundingClientRect().right + 2,
        end: trailing.getBoundingClientRect().left - 2,
      }
      void bridge?.postMessage<boolean>(layout).then((enabled) => {
        if (active && enabled && !bar.classList.contains('ark-window-menu')) {
          bar.classList.add('ark-window-menu')
          update()
        }
      }).catch(() => {})
    }
    const observer = new ResizeObserver(update)
    for (const element of [bar, leading, trailing]) {
      observer.observe(element)
    }
    cleanup(() => {
      active = false
      observer.disconnect()
      bar.classList.remove('ark-window-menu')
      void bridge?.postMessage({ method: 'chrome' }).catch(() => {})
    })
  }, { immediate: true, flush: 'post' })
}
