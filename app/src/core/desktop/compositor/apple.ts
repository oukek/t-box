import type { RuntimeContainer } from '../../app-runtime/containers/runtime'
import { nativeContainers } from '../../app-runtime/containers/native'
import { intersect, subtract } from './regions'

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
  '.assistant-launcher',
  '.switch-bubble',
  '.switch-panel',
  '.switch-backdrop',
  '.runtime-recovery',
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
  let pieces = [clip]
  for (const cover of [...higher, ...covers, ...owner.querySelectorAll('.window-resize')]) {
    if (cover.contains(element)) {
      continue
    }
    const bounds = cover.getBoundingClientRect()
    if (bounds.width && bounds.height) {
      pieces = pieces.flatMap((piece) => subtract(piece, bounds))
    }
  }
  return {
    active: owner.dataset.active === 'true' && !document.querySelector('.application-menu-panel,.system-context-menu,.switch-panel,dialog[open]') && !document.activeElement?.matches('input,textarea,[contenteditable="true"]'),
    radius: Number.parseFloat(getComputedStyle(owner).borderBottomLeftRadius) || 0,
    viewport: innerWidth,
    box: [rect.left, rect.top, rect.width, rect.height],
    pieces: pieces.map((p) => [p.left - rect.left, p.top - rect.top, p.right - p.left, p.bottom - p.top]),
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
        send({ ...command, entry: slots.get(command.id)?.entry })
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
    const view = views.create(!!element.closest('.app-window'))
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
