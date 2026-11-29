// Page changes keep their normal focus and scroll behavior. Only the incoming
// panel moves, so navigation never waits for the previous panel to unmount.
export function enterMobilePage(panel: HTMLElement | undefined, forward: boolean, maxWidth: number) {
  if (!panel?.animate || !window.matchMedia(`(max-width: ${maxWidth}px) and (prefers-reduced-motion: no-preference)`).matches) {
    return
  }
  panel.animate([
    { opacity: 0.55, transform: `translateX(${forward ? 22 : -16}px)` },
    { opacity: 1, transform: 'none' },
  ], { duration: 185, easing: 'cubic-bezier(0.2, 0.72, 0.25, 1)' })
}
