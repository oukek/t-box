import type { Editor } from './editor'
import type { gestures } from './gesture'
import { extendSelection, visible } from './document'
import { center } from './geometry'

export function handleKey(
  e: KeyboardEvent,
  ed: Editor,
  stage: ReturnType<typeof gestures>,
  actions: { save: () => void, newBoard: () => void, copy: () => void },
) {
  const key = e.key.toLowerCase()
  if (
    e.isComposing ||
    e.keyCode === 229 ||
    document.querySelector('dialog[open]') ||
    (['enter', ' ', 'tab'].includes(key) && (e.target as Element)?.closest?.('button')) ||
    (e.target as Element)?.closest?.('input,textarea,[contenteditable="true"]')
  ) {
    return
  }
  if (key === 'escape' && stage.active.value) {
    e.preventDefault()
    stage.cancel()
    return
  }
  if (stage.active.value) {
    return
  }
  const mod = e.metaKey || e.ctrlKey
  const b = ed.item.value
  const parents = ed.doc.value.links.filter((a) => a.tree)
  const parent = parents.find((a) => a.to === b?.id)
  const cursor = ['arrowleft', 'arrowright', 'arrowup', 'arrowdown'].indexOf(key)
  if (mod) {
    switch (key) {
      case 'z':
        ed.undo(e.shiftKey)
        break
      case 'y':
        ed.undo(true)
        break
      case 'a':
        ed.selectAll()
        break
      case 'c':
        if (!e.shiftKey) {
          // Let the copy event mark the clipboard so subsequent external
          // screenshots or text take precedence over the in-memory fragment.
          return
        }
        actions.copy()
        break
      case 'd':
        ed.duplicateSelection()
        break
      case 's':
        actions.save()
        break
      case 'g':
        if (ed.selectedItems.value.length > 1) {
          ed.group()
        }
        break
      case 'n':
        actions.newBoard()
        break
      case '0':
        stage.fitAll()
        break
      case '=':
      case '+':
        stage.zoom(1.2)
        break
      case '-':
        stage.zoom(0.8)
        break
      default:
        return
    }
  } else if (key === 'escape') {
    ed.choose('select')
    ed.select()
  } else if (key === 'delete' || key === 'backspace') {
    ed.erase()
  } else if (b && key === 'tab' && !e.shiftKey) {
    ed.add(b.id, 'right', true)
  } else if (b && key === 'enter' && ed.tree.value) {
    ed.add(parent?.from ?? b.id, 'right', true)
  } else if (key === 'enter' && ed.selected.value.length === 1) {
    ed.startText(ed.selected.value[0])
  } else if (key === ' ' && ed.tree.value && b) {
    if (!e.repeat) {
      ed.patch({ collapsed: !b.collapsed })
    }
  } else if (key === ' ') {
    stage.space.value = true
  } else if (cursor >= 0 && ed.selected.value.length) {
    if (ed.tree.value && b && !e.shiftKey) {
      const c = center(b)
      const ranked = visible(ed.doc.value)
        .blocks
        .filter((n) => n.id !== b.id && n.kind !== 'frame')
        .map((n) => {
          const p = center(n)
          const dx = p.x - c.x
          const dy = p.y - c.y
          const forward = [-dx, dx, -dy, dy][cursor]
          return { id: n.id, cost: forward > 0 ? forward + Math.abs(cursor < 2 ? dy : dx) * 2 : Infinity }
        })
        .sort((a, b) => a.cost - b.cost)
      if (ranked[0] && Number.isFinite(ranked[0].cost)) {
        ed.select([ranked[0].id])
      }
    } else {
      const group = extendSelection(ed.doc.value, ed.selected.value)
      ed.update((next) => {
        for (const n of next.blocks) {
          if (!n.locked && group.has(n.id)) {
            n.x += [-1, 1, 0, 0][cursor] * (e.shiftKey ? 10 : 1)
            n.y += [0, 0, -1, 1][cursor] * (e.shiftKey ? 10 : 1)
          }
        }
      })
    }
  } else {
    const shortcuts = {
      v: 'select',
      h: 'hand',
      p: 'pen',
      m: 'marker',
      e: 'erase',
      r: 'rect',
      o: 'ellipse',
      d: 'diamond',
      a: 'arrow',
      l: 'line',
      t: 'text',
      n: 'note',
      c: 'connect',
      f: 'frame',
    } as const
    const tool = shortcuts[key as keyof typeof shortcuts]
    if (!tool || e.altKey) {
      return
    }
    ed.choose(tool)
  }
  e.preventDefault()
}
