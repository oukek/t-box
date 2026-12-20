import type { RuntimeContainer } from '../../app-runtime/containers/runtime'
import { nativeContainers } from '../../app-runtime/containers/native'
import { compositionRegions, intersect } from './regions'

interface Handler { postMessage(value: object): void }
interface Slot { element: HTMLElement, entry: string, committed(): void }
const slots = new Map<string, Slot>()
const overlays = [
  'dialog[open]',
  '.application-menu-panel',
  '.system-context-menu',
  '.notification-toast',
  '.notification-panel',
  '.desktop-topbar',
  '.desktop-dock',
  '.assistant-window',
  '.assistant-launcher__face',
  '.assistant-launcher__hint',
  '.assistant-launcher__status',
  '.desktop-file-drop',
  '.desktop-file-drop-error',
  '.offline-banner',
  '.switch-bubble',
  '.switch-panel',
  '.switch-backdrop',
  '.app-file-drop-target',
  '[popover]',
].join(',')
function placement(element: HTMLElement, covers: Element[], windows: HTMLElement[]) {
  const owner = element.closest<HTMLElement>('.app-window')
  if (!owner || element.closest('[inert],[aria-hidden="true"]') || document.querySelector('dialog[open]:not([data-window-dialog])')) {
    return {}
  }
  const rect = element.getBoundingClientRect()
  const clip = intersect(rect, { left: 0, top: 0, right: innerWidth, bottom: innerHeight })
  if (!clip) {
    return {}
  }
  const higher = windows.filter((w) => Number(w.style.zIndex) > Number(owner.style.zIndex))
  const masks = [...higher, ...covers].flatMap((cover) => {
    if (cover.contains(element)) {
      return []
    }
    const bounds = cover.getBoundingClientRect()
    if (!intersect(clip, bounds)) {
      return []
    }
    const corner = getComputedStyle(cover).borderTopLeftRadius
    const half = Math.min(bounds.width, bounds.height) / 2
    const radius = Math.min(half, (Number.parseFloat(corner) || 0) * (corner.endsWith('%') ? half / 50 : 1))
    return [{ bounds, radius }]
  })
  const grips = Array.from(owner.querySelectorAll('.window-resize'), (edge) => edge.getBoundingClientRect())
  return {
    active: owner.dataset.active === 'true' && !document.querySelector('.application-menu-panel,.system-context-menu,.switch-panel,dialog[open]') && !document.activeElement?.matches('input,textarea,[contenteditable="true"]'),
    radius: Number.parseFloat(getComputedStyle(owner).borderBottomLeftRadius) || 0,
    viewport: innerWidth,
    viewportHeight: innerHeight,
    box: [rect.left, rect.top, rect.width, rect.height],
    ...compositionRegions(rect, clip, masks, grips),
  }
}

function compositor(handler: Handler) {
  const session = crypto.randomUUID()
  function send(command: object) {
    handler.postMessage(JSON.parse(JSON.stringify({ ...command, session })))
  }
  send({ action: 'reset' })
  const views = nativeContainers({
    post(command) {
      if (command.action === 'open') {
        const slot = slots.get(command.id)
        const panel = slot?.element.closest<HTMLElement>('[data-quick-panel]')
        send({ ...command, entry: slot?.entry, ...(panel && { panel: panel.dataset.quickPanel, panelCommand: panel.dataset.quickCommand, token: panel.dataset.token, panelWidth: Number(panel.dataset.panelWidth) || undefined, panelHeight: Number(panel.dataset.panelHeight) || undefined, panelRemember: panel.dataset.panelRemember !== 'false' }) })
      } else {
        send(command)
      }
    },
  })
  Object.assign(window, {
    __arkDeliver(id: string, message: { type?: string }, lost: boolean) {
      if (message?.type === 'ark.committed' && !lost) {
        slots.get(id)?.committed()
        return
      }
      if (message?.type === 'ark.activate' && !lost) {
        const element = slots.get(id)?.element
        if (element?.getClientRects().length && !element.closest('[inert]') && !document.querySelector('dialog[open]:not([data-window-dialog])')) {
          element.dispatchEvent(new Event('pointerdown', { bubbles: true }))
        }
        return
      }
      views.receive(id, message, lost)
    },
  })
  let last = ''
  let raf = 0
  function refresh() {
    raf = 0
    if (!slots.size) {
      return
    }
    const covers = Array.from(document.querySelectorAll(overlays))
    const windows = Array.from(document.querySelectorAll<HTMLElement>('.app-window:not([inert])'))
    const items = Object.fromEntries(Array.from(slots, ([id, slot]) => [id, placement(slot.element, covers, windows)]))
    const key = JSON.stringify(items)
    if (key !== last) {
      send({ action: 'layout', items })
      last = key
    }
    if (document.getAnimations().some((a) => a.playState === 'running' && a.effect?.getTiming().iterations !== Infinity)) {
      invalidate()
    }
  }
  function invalidate() {
    if (!raf && slots.size) {
      raf = requestAnimationFrame(refresh)
    }
  }
  const changes = new MutationObserver(invalidate)
  const sizes = new ResizeObserver(invalidate)
  for (const event of ['focusin', 'focusout', 'resize', 'scroll', 'toggle', 'transitionrun', 'transitionend', 'animationstart', 'animationend']) {
    window.addEventListener(event, invalidate, true)
  }
  window.addEventListener('pagehide', () => send({ action: 'reset' }))
  return (element: HTMLElement, entry: string): RuntimeContainer => {
    const view = views.create(!!element.closest('.app-window,[data-quick-panel]'))
    const { id, transport } = view
    let committed!: () => void
    const documentCommitted = new Promise<void>((resolve) => {
      committed = resolve
    })
    return {
      embedded: view.embedded,
      documentCommitted,
      focus: view.focus,
      transport: {
        ...transport,
        start(handshake, receive, lost) {
          if (!slots.size) {
            changes.observe(document.body, { attributes: true, childList: true, subtree: true })
          }
          slots.set(id, { element, entry, committed })
          sizes.observe(element)
          transport.start(handshake, receive, lost)
          invalidate()
        },
        close(retire) {
          slots.delete(id)
          sizes.unobserve(element)
          if (!slots.size) {
            changes.disconnect()
          }
          transport.close(retire)
        },
      },
    }
  }
}
let attach: ReturnType<typeof compositor> | undefined
export function appleWindow(entry: string, digest: string) {
  const handler = (window as Window & { webkit?: { messageHandlers?: { arkWindows?: Handler } } }).webkit?.messageHandlers?.arkWindows
  if (!handler || !entry.startsWith('http://127.0.0.1:') || !entry.endsWith('/' + digest + '/')) {
    return
  }
  try {
    if (localStorage.getItem('tbox.runtime.container') === 'iframe') {
      return
    }
    attach ??= compositor(handler)
    const mount = attach
    return (element: HTMLElement) => mount(element, entry)
  } catch {
    return undefined
  }
}
