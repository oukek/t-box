import type { Block, Board, Bounds, Point, Shape } from '@t-box/whiteboard-contracts'
import type { Ref } from 'vue'
import type { Direction } from './document'
import type { Editor } from './editor'
import { computed, reactive, ref, shallowRef } from 'vue'
import { assignFrame, block, copy, extendSelection, isStroke, remove, reparent, visible } from './document'
import {
  between,
  center,
  clamp,
  fit,
  fullBounds,
  inkPoints,
  intersects,
  resize,
  round,
  union,
} from './geometry'

interface Pointer {
  id: number
  at: Point
  start: Point
  prior: Board
  keys: Set<string>
  type: 'move' | 'marquee' | 'draw' | 'pan' | 'resize' | 'erase' | 'connect' | 'rotate'
  source?: string
  corner?: string
  dir?: Direction
  bounds?: Bounds
  moved?: boolean
  shape?: Shape
  points?: Point[]
}
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
const relative = (a: Point, b: Point) => ({ x: a.x - b.x, y: a.y - b.y })
export function gestures(editor: Editor, host: Ref<HTMLElement | undefined>, notify: (text: string) => void) {
  const { doc, tool, selected } = editor
  const stage = reactive({ x: 0, y: 0, scale: 1, width: 700, height: 500 })
  const active = shallowRef<Pointer>()
  const box = ref<Bounds>()
  const stroke = shallowRef<Block>()
  const guides = ref<{ x?: number, y?: number }>({})
  const connector = ref<{ a: Point, b: Point }>()
  const viewport = computed(() => ({
    x: -stage.x / stage.scale,
    y: -stage.y / stage.scale,
    w: stage.width / stage.scale,
    h: stage.height / stage.scale,
  }))
  const space = ref(false)
  const snap = ref(true)
  const touches = new Map<number, Point>()
  let pinch: { distance: number, scale: number, point: Point } | undefined
  let lastTap: { key: string, time: number } | undefined
  let penActive = false
  function world(p: Point): Point {
    return { x: (p.x - stage.x) / stage.scale, y: (p.y - stage.y) / stage.scale }
  }
  function screen(p: Point): Point {
    return { x: p.x * stage.scale + stage.x, y: p.y * stage.scale + stage.y }
  }
  function pixel(e: MouseEvent) {
    const r = host.value!.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }
  let fitted: { x: number, y: number, scale: number } | undefined
  let measured = false
  function measure(first = false) {
    const element = host.value
    if (!element || element.clientWidth < 1 || element.clientHeight < 1) {
      return
    }
    const x = element.clientWidth
    const y = element.clientHeight
    if (measured && !first && x === stage.width && y === stage.height) {
      return
    }
    // Refit only while the user is looking at the whole board. Moving or
    // zooming the camera opts out until the next explicit "fit all".
    const automatic = first || !measured || (fitted &&
      fitted.x === stage.x && fitted.y === stage.y && fitted.scale === stage.scale &&
      !active.value && !pinch && !editor.editing.value)
    measured = true
    stage.x += (x - stage.width) / 2
    stage.y += (y - stage.height) / 2
    stage.width = x
    stage.height = y
    if (automatic) {
      fitAll()
    } else {
      fitted = undefined
    }
  }
  function fitAll(bounds?: Bounds) {
    fitted = undefined
    if (!bounds && !doc.value.blocks.length) {
      stage.x = stage.width / 2
      stage.y = stage.height / 2
      stage.scale = 1
      return
    }
    const narrow = stage.width <= 540
    const top = narrow ? 54 : 72
    const bottom = narrow ? 74 : 54
    const next = fit(
      bounds ?? fullBounds(visible(doc.value)),
      stage.width,
      Math.max(40, stage.height - top - bottom),
      Math.min(16, stage.width * 0.04),
    )
    Object.assign(stage, { ...next, y: next.y + top })
    if (!bounds) {
      fitted = { x: stage.x, y: stage.y, scale: stage.scale }
    }
  }
  function zoom(factor: number, p: Point = { x: stage.width / 2, y: stage.height / 2 }) {
    const anchor = world(p)
    stage.scale = clamp(stage.scale * factor, 0.035, 8)
    stage.x = p.x - anchor.x * stage.scale
    stage.y = p.y - anchor.y * stage.scale
  }
  function wheel(e: WheelEvent) {
    if (editor.editing.value) {
      return
    }
    e.preventDefault()
    if (e.ctrlKey || e.metaKey || e.deltaMode !== 0) {
      zoom(Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.009)), pixel(e))
    } else {
      stage.x -= e.deltaX
      stage.y -= e.deltaY
    }
  }
  function keyAt(x: number, y: number, ignore?: Set<string>) {
    for (const el of document.elementsFromPoint(x, y)) {
      const node = el.closest<SVGGElement>('[data-block],[data-edge]')
      const key = node?.dataset.block ?? node?.dataset.edge
      if (key && host.value?.contains(node!) && !ignore?.has(key)) {
        return key
      }
    }
  }
  function clear() {
    active.value = undefined
    box.value = undefined
    stroke.value = undefined
    guides.value = {}
    connector.value = undefined
  }
  function cancel() {
    if (active.value) {
      doc.value = active.value.prior
    }
    clear()
  }
  const makePen = (kind: Shape, p: Point) => {
    const { color, fill, weight, dash, size, opacity } = editor.style
    const base = block(kind, p.x, p.y, 1, 1)
    return {
      ...base,
      color: kind === 'marker' && color === '#17444a' ? '#f8c630' : color,
      fill:
        kind === 'note' && fill === 'none'
          ? '#ffefaf'
          : kind === 'frame' && fill === 'none'
            ? '#f4f8f9'
            : isStroke(kind)
              ? 'none'
              : fill,
      weight: kind === 'marker' ? Math.min(80, weight * 5) : kind === 'frame' ? 1 : weight,
      size,
      opacity: kind === 'marker' ? Math.max(0.05, 0.4 * opacity) : opacity,
      dash,
    }
  }
  function down(e: PointerEvent) {
    if (e.button !== 0 && e.button !== 1) {
      return
    }
    if (penActive && e.pointerType === 'touch') {
      return
    }
    if (e.pointerType === 'pen') {
      penActive = true
    }
    editor.finishText()
    host.value?.focus({ preventScroll: true })
    e.preventDefault()
    const target = e.target as Element
    const surface = e.currentTarget as SVGSVGElement
    surface.setPointerCapture(e.pointerId)
    const at = pixel(e)
    const p = world(at)
    if (e.pointerType === 'touch') {
      touches.set(e.pointerId, at)
      if (touches.size >= 2) {
        cancel()
        const [a, b] = [...touches.values()]
        pinch = {
          distance: Math.max(5, distance(a, b)),
          scale: stage.scale,
          point: world(center(between(a, b))),
        }
        return
      }
    }
    if (active.value) {
      return
    }
    const key = target.closest<HTMLElement>('[data-block],[data-edge]')?.dataset
    const hit = key?.block ?? key?.edge
    const corner = target.closest<HTMLElement>('[data-handle]')?.dataset.handle
    const dir = target.closest<HTMLElement>('[data-plus]')?.dataset.plus as Direction | undefined
    const start: Pointer = {
      id: e.pointerId,
      at,
      start: p,
      prior: doc.value,
      keys: new Set(selected.value),
      type: 'pan',
    }
    active.value = start
    if (space.value || tool.value === 'hand' || e.button === 1) {
      return
    }
    const b = doc.value.blocks.find((b) => b.id === hit)
    if (corner || dir) {
      const current = editor.item.value
      if (dir && current) {
        start.type = 'connect'
        start.source = current.id
        start.dir = dir
        connector.value = { a: center(current), b: p }
      } else if (corner) {
        start.type = corner === 'rotate' ? 'rotate' : 'resize'
        start.bounds = editor.hitBox()
        start.corner = corner
        start.keys = new Set(editor.selectedItems.value.filter((i) => !i.locked).map((i) => i.id))
      }
      return
    }
    if (tool.value === 'erase') {
      start.type = 'erase'
      start.keys.clear()
      if (hit) {
        start.keys.add(hit)
        previewErase(start)
      }
      return
    }
    if (tool.value === 'connect') {
      if (!b) {
        editor.select()
        clear()
        return
      }
      const first = editor.item.value
      if (first && first.id !== b.id) {
        editor.connect(first.id, b.id)
        clear()
        return
      }
      editor.select([b.id])
      start.type = 'connect'
      start.source = b.id
      connector.value = { a: center(b), b: p }
      return
    }
    if (tool.value !== 'select') {
      if (tool.value === 'image') {
        clear()
        return
      }
      start.type = 'draw'
      start.shape = tool.value
      start.points = [p]
      stroke.value = makePen(tool.value, p)
      return
    }
    if (hit) {
      if (lastTap?.key === hit && performance.now() - lastTap.time < 340 && !e.shiftKey && !e.metaKey) {
        lastTap = undefined
        clear()
        editor.startText(hit)
        return
      }
      if (e.shiftKey || e.metaKey) {
        const next = new Set(selected.value)
        if (next.has(hit)) {
          next.delete(hit)
        } else {
          next.add(hit)
        }
        editor.select([...next])
      } else if (!selected.value.includes(hit)) {
        editor.select(
          [...extendSelection(doc.value, [hit], false)].filter(
            (id) => doc.value.blocks.find((b) => b.id === id)?.container !== hit,
          ),
        )
      }
      if (!b || b.locked || !selected.value.includes(hit)) {
        lastTap = { key: hit, time: performance.now() }
        clear()
        return
      }
      start.type = 'move'
      start.source = b.id
      start.keys = extendSelection(doc.value, selected.value)
      start.bounds = union(doc.value.blocks.filter((b) => start.keys.has(b.id) && !b.locked))
    } else {
      lastTap = undefined
      if (!e.shiftKey) {
        start.keys.clear()
        editor.select()
      }
      start.type = 'marquee'
    }
  }
  function previewErase(action: Pointer) {
    const next = copy(action.prior)
    remove(next, action.keys)
    doc.value = next
  }
  function snapDelta(a: Pointer, delta: Point) {
    const b = a.bounds!
    const result: { x?: number, y?: number } = {}
    let dx = 6 / stage.scale
    let dy = dx
    for (const other of a.prior.blocks) {
      if (!a.keys.has(other.id) && other.kind !== 'frame') {
        for (const k of [0, 0.5, 1]) {
          const x = other.x + k * other.w
          const y = other.y + k * other.h
          const diffX = Math.abs(x - (b.x + k * b.w + delta.x))
          const diffY = Math.abs(y - (b.y + k * b.h + delta.y))
          if (diffX < dx) {
            delta.x = x - b.x - k * b.w
            dx = diffX
            result.x = x
          }
          if (diffY < dy) {
            delta.y = y - b.y - k * b.h
            dy = diffY
            result.y = y
          }
        }
      }
    }
    guides.value = result
  }
  function move(e: PointerEvent) {
    const at = pixel(e)
    if (touches.has(e.pointerId)) {
      touches.set(e.pointerId, at)
      if (pinch && touches.size >= 2) {
        const [a, b] = [...touches.values()]
        const mid = center(between(a, b))
        stage.scale = clamp((pinch.scale * distance(a, b)) / pinch.distance, 0.035, 8)
        stage.x = mid.x - pinch.point.x * stage.scale
        stage.y = mid.y - pinch.point.y * stage.scale
        return
      }
    }
    const a = active.value
    if (!a || a.id !== e.pointerId) {
      return
    }
    if (!a.moved && distance(at, a.at) < 2) {
      return
    }
    a.moved = true
    const p = world(at)
    const delta = relative(p, a.start)
    switch (a.type) {
      case 'pan':
        stage.x += at.x - a.at.x
        stage.y += at.y - a.at.y
        a.at = at
        break
      case 'marquee':
        box.value = between(a.start, p)
        break
      case 'connect':
        if (connector.value) {
          connector.value.b = p
        }
        break
      case 'erase': {
        const key = keyAt(e.clientX, e.clientY)
        if (key && !a.keys.has(key)) {
          a.keys.add(key)
          previewErase(a)
        }
        break
      }
      case 'draw': {
        const shape = a.shape!
        const pen = stroke.value!
        if (e.shiftKey) {
          if (isStroke(shape)) {
            const angle = (Math.round((Math.atan2(delta.y, delta.x) * 4) / Math.PI) * Math.PI) / 4
            const length = distance(p, a.start)
            p.x = a.start.x + Math.cos(angle) * length
            p.y = a.start.y + Math.sin(angle) * length
          } else {
            p.y = a.start.y + Math.abs(delta.x) * (Math.sign(delta.y) || 1)
          }
        }
        if (isStroke(shape)) {
          if (shape === 'pen' || shape === 'marker') {
            if (a.points!.length < 19000 && distance(p, a.points!.at(-1)!) * stage.scale > 1.1) {
              a.points!.push(p)
            }
          } else {
            a.points = [a.start, p]
          }
          stroke.value = { ...pen, ...inkPoints(a.points!.length > 1 ? a.points! : [a.start, p]) }
        } else {
          stroke.value = { ...pen, ...between(a.start, p) }
        }
        break
      }
      case 'move':
      case 'resize':
      case 'rotate': {
        const origin = a.bounds!
        const loc = center(origin)
        const angle =
          ((Math.atan2(p.y - loc.y, p.x - loc.x) - Math.atan2(a.start.y - loc.y, a.start.x - loc.x)) * 180) /
          Math.PI
        if (a.type === 'move' && snap.value && !e.altKey) {
          snapDelta(a, delta)
        }
        const corner = a.corner ?? ''
        const left = corner.includes('w')
        const top = corner.includes('n')
        let w = Math.max(4, origin.w + delta.x * (left ? -1 : 1))
        let h = Math.max(4, origin.h + delta.y * (top ? -1 : 1))
        if (e.shiftKey || editor.item.value?.kind === 'image') {
          const ratio = origin.w / origin.h
          w = Math.max(w, h * ratio)
          h = w / ratio
        }
        const next = {
          x: left ? origin.x + origin.w - w : origin.x,
          y: top ? origin.y + origin.h - h : origin.y,
          w,
          h,
        }
        const blocks = a.prior.blocks.map((b) => {
          if (!a.keys.has(b.id) || b.locked) {
            return b
          }
          const t = { ...b }
          if (a.type === 'move') {
            t.x = round(b.x + delta.x)
            t.y = round(b.y + delta.y)
          } else if (a.type === 'resize') {
            resize(t, origin, next)
          } else {
            t.rotation = round(((b.rotation ?? 0) + (e.shiftKey ? Math.round(angle / 15) * 15 : angle)) % 360)
          }
          return t
        })
        doc.value = { ...a.prior, blocks }
      }
    }
  }
  function up(e: PointerEvent, cancelled = false) {
    if (e.pointerType === 'pen') {
      penActive = false
    }
    if (touches.delete(e.pointerId) && touches.size < 2) {
      pinch = undefined
    }
    const a = active.value
    if (!a || a.id !== e.pointerId) {
      return
    }
    if (cancelled) {
      cancel()
      return
    }
    if (a.type === 'draw' && stroke.value) {
      const b = stroke.value
      if (isStroke(b.kind) && !b.points) {
        Object.assign(
          b,
          inkPoints([
            a.start,
            { x: a.start.x + (b.kind === 'arrow' || b.kind === 'line' ? 120 : 0.2), y: a.start.y },
          ]),
        )
      }
      if (!isStroke(b.kind) && (!a.moved || b.w < 4 || b.h < 4)) {
        b.w = b.kind === 'text' ? 188 : b.kind === 'frame' ? 440 : 158
        b.h = b.kind === 'text' ? 50 : b.kind === 'frame' ? 284 : b.kind === 'note' ? 140 : 86
        b.x -= b.w / 2
        b.y -= b.h / 2
      }
      if (
        editor.update((next) => {
          assignFrame(next, b)
          if (b.kind === 'frame') {
            next.blocks.unshift(b)
          } else {
            next.blocks.push(b)
          }
        }) &&
        !['pen', 'marker'].includes(b.kind)
      ) {
        editor.choose('select')
        editor.select([b.id])
        if (b.kind === 'text' || b.kind === 'note' || b.kind === 'frame') {
          editor.startText(b.id)
        }
      }
    } else if (a.type === 'marquee' && box.value) {
      editor.select([
        ...new Set([
          ...a.keys,
          ...visible(doc.value)
            .blocks
            .filter((b) => !b.locked && intersects(b, box.value!) && b.kind !== 'frame')
            .map((b) => b.id),
        ]),
      ])
    } else if (a.type === 'connect') {
      const end = keyAt(e.clientX, e.clientY)
      if (!a.moved && a.dir) {
        editor.add(a.source!, a.dir, editor.tree.value)
      } else if (end && a.source && end !== a.source && doc.value.blocks.some((b) => b.id === end)) {
        editor.connect(a.source, end)
      }
    } else if (['move', 'resize', 'rotate', 'erase'].includes(a.type)) {
      if (a.moved && a.type === 'move') {
        const next = copy(doc.value)
        for (const b of next.blocks) {
          if (a.keys.has(b.id) && !b.locked) {
            assignFrame(next, b)
          }
        }
        if (a.source && a.prior.links.some((e) => e.tree && e.to === a.source)) {
          const target = keyAt(e.clientX, e.clientY, a.keys)
          if (target && next.blocks.some((b) => b.id === target && b.kind !== 'frame')) {
            try {
              reparent(next, a.source, target)
            } catch {
              notify('不能把分支移动到自己的子项下')
            }
          }
        }
        doc.value = next
      }
      if (a.type === 'move' && !a.moved && a.source) {
        lastTap = { key: a.source, time: performance.now() }
      }
      if (doc.value !== a.prior) {
        editor.commit(doc.value, a.prior)
      }
    }
    clear()
  }
  return {
    stage,
    active,
    box,
    stroke,
    guides,
    connector,
    space,
    snap,
    viewport,
    world,
    screen,
    fitAll,
    measure,
    zoom,
    wheel,
    down,
    move,
    up,
    cancel,
  }
}
