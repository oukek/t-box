import type { ApplicationLayout, SafeAreaInsets } from '@t-box/app-contracts'
import { ref, shallowRef } from 'vue'
import { downloadAudience } from './native-runtime/download-targets'

function supportsWindowBar() {
  return !!window.__TBOX_DESKTOP_KEY__ || (downloadAudience(navigator) === 'desktop' && window.innerWidth >= 800)
}
// Establish the window size before the host's first render, including deep links.
export const hasWindowBar = ref(typeof window !== 'undefined' && supportsWindowBar())

const edges = ['top', 'right', 'bottom', 'left'] as const
export const safeArea = shallowRef<SafeAreaInsets | null>(null)

export function applicationLayout(hostHandlesTop: boolean): ApplicationLayout | null {
  const insets = safeArea.value
  if (!insets) {
    return null
  }
  return Object.freeze({
    safeArea: insets,
    contentSafeArea: hostHandlesTop ? Object.freeze({ ...insets, top: 0 }) : insets,
  })
}

export function observeViewport(): () => void {
  // Each edge has its own dimension so even a left/right swap causes a resize.
  const probes = edges.map((edge) => {
    const probe = document.createElement('div')
    probe.style.cssText = 'position:fixed;inset:0 auto auto 0;width:0;visibility:hidden;pointer-events:none;height:var(--tbox-safe-' + edge + ')'
    document.body.append(probe)
    return probe
  })
  const measure = () => {
    const next = Object.fromEntries(edges.map((edge, i) => [edge, probes[i]!.getBoundingClientRect().height])) as SafeAreaInsets
    if (edges.some((edge) => next[edge] !== safeArea.value?.[edge])) {
      safeArea.value = Object.freeze(next)
    }
  }
  measure()
  const observer = new ResizeObserver(measure)
  probes.forEach((probe) => observer.observe(probe))
  const viewport = window.visualViewport
  const preventPageZoom = (event: Event) => event.preventDefault()
  const update = () => {
    hasWindowBar.value = supportsWindowBar()
    const height = viewport?.height || window.innerHeight
    document.documentElement.style.setProperty('--visible-height', `${height}px`)
    const focused = document.activeElement
    const keyboardOpen = window.innerHeight - height > 120 && (focused instanceof HTMLTextAreaElement || focused instanceof HTMLInputElement)
    document.documentElement.classList.toggle('keyboard-open', keyboardOpen)
  }
  update()
  viewport?.addEventListener('resize', update)
  window.addEventListener('resize', update)
  document.addEventListener('focusin', update)
  document.addEventListener('focusout', update)
  // WKWebView/Safari can ignore viewport zoom limits; keep page gestures at 1x.
  document.addEventListener('gesturestart', preventPageZoom, { passive: false })
  document.addEventListener('gesturechange', preventPageZoom, { passive: false })
  return () => {
    observer.disconnect()
    probes.forEach((probe) => probe.remove())
    viewport?.removeEventListener('resize', update)
    window.removeEventListener('resize', update)
    document.removeEventListener('focusin', update)
    document.removeEventListener('focusout', update)
    document.removeEventListener('gesturestart', preventPageZoom)
    document.removeEventListener('gesturechange', preventPageZoom)
    document.documentElement.classList.remove('keyboard-open')
    document.documentElement.style.removeProperty('--visible-height')
  }
}
