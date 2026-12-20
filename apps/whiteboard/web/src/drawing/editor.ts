import type { Block, Board, Bounds, Link, Point } from '@t-box/whiteboard-contracts'
import type { Direction, Fragment, Tool } from './document'
import { BoardError } from '@t-box/whiteboard-contracts'
import { computed, reactive, ref, shallowRef } from 'vue'
import { layeredLayout, treeLayout } from '../diagram/layout'
import {
  addRelated,
  branch,
  copy,
  duplicate,
  fragment,
  id,
  immutable,
  insert,
  isLabel,
  link,
  remove,
  splitLink,
  translate,
  visible,
} from './document'
import { center, fullBounds, routed, union } from './geometry'

export type Editor = ReturnType<typeof createEditor>
export function createEditor(
  initial: Board,
  changed: (board: Board) => void,
  notify: (message: string) => void,
) {
  const doc = shallowRef(initial)
  const tool = ref<Tool>('select')
  const style = reactive({ color: '#17444a', fill: 'none', weight: 3, opacity: 1, dash: false, size: 17 })
  const selected = ref<string[]>([])
  const editing = ref('')
  const editingText = ref('')
  const selectedItems = computed(() => doc.value.blocks.filter((b) => selected.value.includes(b.id)))
  const item = computed(() => (selectedItems.value.length === 1 ? selectedItems.value[0] : undefined))
  const edge = computed(() =>
    selected.value.length === 1 ? doc.value.links.find((e) => e.id === selected.value[0]) : undefined,
  )
  const tree = computed(
    () =>
      !!item.value &&
      doc.value.links.some((e) => e.tree && (item.value?.id === e.from || item.value?.id === e.to)),
  )
  const model = shallowRef<Fragment>()
  const undoList = shallowRef<Board[]>([])
  const redoList = shallowRef<Board[]>([])
  function select(ids: string[] = []) {
    selected.value = ids
  }
  function commit(next: Board, prior = doc.value) {
    try {
      const value = immutable(next)
      if (JSON.stringify(value) === JSON.stringify(prior)) {
        doc.value = prior
        return false
      }
      const max = Math.min(90, Math.max(8, Math.floor(8_000_000 / JSON.stringify(prior).length)))
      undoList.value = [...undoList.value.slice(1 - max), prior]
      redoList.value = []
      doc.value = value
      changed(value)
      return true
    } catch (e) {
      doc.value = prior
      notify(e instanceof Error ? e.message : '操作失败')
      return false
    }
  }
  function update(action: (next: Board) => void) {
    try {
      const next = copy(doc.value)
      action(next)
      return commit(next)
    } catch (e) {
      notify(e instanceof Error ? e.message : '操作失败')
      return false
    }
  }
  function undo(redo = false) {
    const [from, to] = redo ? [redoList, undoList] : [undoList, redoList]
    if (!from.value.length) {
      return
    }
    const next = from.value.at(-1)!
    from.value = from.value.slice(0, -1)
    to.value = [...to.value, doc.value]
    doc.value = next
    select()
    editing.value = ''
    changed(next)
  }
  function patch(values: Partial<Block>, includeLocked = false) {
    if (!selectedItems.value.length) {
      Object.assign(style, values)
      return
    }
    update((next) => {
      for (const b of next.blocks) {
        if (selected.value.includes(b.id) && (!b.locked || includeLocked)) {
          Object.assign(b, values)
        }
      }
    })
  }
  function patchEdge(values: Partial<Link>) {
    update((next) => {
      const e = next.links.find((e) => e.id === edge.value?.id)
      if (e) {
        Object.assign(e, values)
      }
    })
  }
  function startText(key: string, all = true) {
    const b = doc.value.blocks.find((b) => b.id === key)
    const e = doc.value.links.find((e) => e.id === key)
    if ((b && !b.locked && isLabel(b)) || e) {
      select([key])
      editingText.value = all ? (b?.text ?? e!.text) : ''
      editing.value = key
    }
  }
  function finishText(cancel = false) {
    const key = editing.value
    if (!key) {
      return
    }
    editing.value = ''
    if (cancel) {
      return
    }
    const text = editingText.value.trimEnd()
    update((next) => {
      const b = next.blocks.find((b) => b.id === key)
      const e = next.links.find((e) => e.id === key)
      if (b) {
        b.text = text.slice(0, 4000)
        if (b.kind === 'text' || b.kind === 'note') {
          if (b.kind === 'text') {
            b.w = Math.max(
              b.w,
              Math.min(480, Math.max(...b.text.split('\n').map((v) => v.length)) * b.size + 10),
            )
          }
          const rows = b.text
            .split('\n')
            .reduce(
              (sum, line) => sum + Math.max(1, Math.ceil((line.length * b.size) / Math.max(10, b.w - 18))),
              0,
            )
          b.h = Math.max(b.h, rows * b.size * 1.34 + 14)
        }
      }
      if (e) {
        e.text = text.trim().slice(0, 120)
      }
    })
  }
  function choose(t: Tool) {
    finishText()
    tool.value = t
    if (t !== 'select' && t !== 'connect') {
      select()
    }
  }
  function erase() {
    if (update((next) => remove(next, selected.value))) {
      select()
    }
  }
  function copyItems() {
    if (!selectedItems.value.length) {
      return
    }
    model.value = copy(fragment(doc.value, selected.value))
  }
  function duplicateItems(source: Fragment) {
    const f = translate(duplicate(source), { x: 26, y: 26 })
    if (update((next) => insert(next, f))) {
      select(f.blocks.map((b) => b.id))
      return f
    }
  }
  function duplicateSelection() {
    if (selectedItems.value.length) {
      duplicateItems(fragment(doc.value, selected.value))
    }
  }
  function pasteItems() {
    if (model.value) {
      model.value = duplicateItems(model.value) ?? model.value
    }
  }
  function place(f: Fragment, at: Point, title?: string) {
    const origin = center(fullBounds(f))
    const nodes = translate(duplicate(f), { x: at.x - origin.x, y: at.y - origin.y })
    if (update((next) => {
      if (title && !next.blocks.length && next.title === '未命名画板') {
        next.title = title
      }
      insert(next, nodes)
    })) {
      select(nodes.blocks.map((b) => b.id))
      tool.value = 'select'
      return nodes
    }
  }
  function connect(a: string, b: string) {
    if (
      update((d) => {
        if (d.links.some((e) => e.from === a && e.to === b)) {
          throw BoardError.BOARD_FORMAT('这两个节点已经连接')
        }
        const e = link(a, b)
        d.links.push(e)
      })
    ) {
      select([b])
    }
  }
  function add(key: string, direction: Direction, asTree: boolean) {
    let newId = ''
    if (
      update((next) => {
        const b = next.blocks.find((b) => b.id === key)
        if (b && !b.locked) {
          newId = addRelated(next, b, direction, asTree)
        }
      }) &&
      newId
    ) {
      startText(newId)
    }
  }
  function insertStep() {
    const e = edge.value
    if (!e) {
      return
    }
    const point = routed(doc.value).find((p) => p.e.id === e.id)?.mid
    if (!point) {
      return
    }
    let key = ''
    if (
      update((next) => {
        key = splitLink(next, e, point)
      })
    ) {
      startText(key)
    }
  }
  function group() {
    patch({
      group: selectedItems.value.every((b) => b.group && b.group === selectedItems.value[0].group)
        ? undefined
        : id(),
    })
  }
  function order(front: boolean) {
    update((next) => {
      const members = next.blocks.filter((b) => selected.value.includes(b.id) && !b.locked)
      const others = next.blocks.filter((b) => !members.includes(b))
      next.blocks = front ? [...others, ...members] : [...members, ...others]
    })
  }
  function align(mode: 'left' | 'center' | 'top' | 'middle' | 'horizontal' | 'vertical') {
    update((next) => {
      const arr = next.blocks.filter((b) => selected.value.includes(b.id) && !b.locked)
      const box = union(arr)
      if (mode === 'horizontal' || mode === 'vertical') {
        if (arr.length < 3) {
          return
        }
        const axis = mode === 'horizontal' ? 'x' : 'y'
        const size = mode === 'horizontal' ? 'w' : 'h'
        arr.sort((a, b) => a[axis] - b[axis])
        const gap = (box[size] - arr.reduce((s, b) => s + b[size], 0)) / (arr.length - 1)
        let pos = box[axis]
        for (const b of arr) {
          b[axis] = pos
          pos += b[size] + gap
        }
      } else {
        for (const b of arr) {
          if (mode === 'left' || mode === 'center') {
            b.x = box.x + (mode === 'left' ? 0 : (box.w - b.w) / 2)
          } else {
            b.y = box.y + (mode === 'top' ? 0 : (box.h - b.h) / 2)
          }
        }
      }
    })
  }
  function arrange(horizontal: boolean) {
    return update((next) => {
      const keys = selected.value.length
        ? branch(next, selected.value)
        : new Set(next.blocks.map((b) => b.id))
      const blocks = next.blocks.filter(
        (b) => keys.has(b.id) && isLabel(b) && b.kind !== 'frame' && !b.container && !b.locked,
      )
      if (blocks.length < 2) {
        throw BoardError.BOARD_FORMAT('请选择至少两个未锁定、位于画框外的节点')
      }
      const ids = new Set(blocks.map((b) => b.id))
      const links = next.links.filter((e) => ids.has(e.from) && ids.has(e.to) && e.sequence === undefined)
      const origin = union(blocks)
      if (links.length && links.every((e) => e.tree)) {
        treeLayout(blocks, links, horizontal)
        for (const e of links) {
          e.style = horizontal ? 'curve' : 'elbow'
        }
      } else {
        layeredLayout(blocks, links, horizontal)
      }
      const after = union(blocks)
      translate({ blocks, links }, { x: origin.x - after.x, y: origin.y - after.y })
    })
  }
  function selectAll() {
    select(
      visible(doc.value)
        .blocks.filter((b) => !b.locked)
        .map((b) => b.id),
    )
  }
  function hitBox(): Bounds | undefined {
    return selectedItems.value.length ? union(selectedItems.value) : undefined
  }
  return {
    doc,
    style,
    tool,
    selected,
    selectedItems,
    item,
    edge,
    tree,
    editing,
    editingText,
    undoList,
    redoList,
    model,
    hitBox,
    select,
    choose,
    update,
    commit,
    undo,
    patch,
    patchEdge,
    erase,
    startText,
    finishText,
    copyItems,
    duplicateSelection,
    pasteItems,
    place,
    connect,
    add,
    insertStep,
    group,
    order,
    align,
    arrange,
    selectAll,
  }
}
