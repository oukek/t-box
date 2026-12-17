import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { menuPosition, registerContextMenuProvider, useContextMenu } from '../src/core/desktop/context-menu/useContextMenu'

test('context menus merge ordered providers after local actions and remove obsolete registrations', () => {
  const dom = new JSDOM('<button>图标</button>')
  const previous = globalThis.HTMLElement
  globalThis.HTMLElement = dom.window.HTMLElement
  const action = () => {}
  const { state, showMenu, closeMenu } = useContextMenu()
  const old = registerContextMenuProvider({ id: 'system', order: 100, getItems: () => [{ label: '旧版本', action }] })
  const system = registerContextMenuProvider({
    id: 'system',
    order: 100,
    getItems: (context) => context.type === 'shortcut' ? [{ label: '应用信息', action }] : [],
  })
  const first = registerContextMenuProvider({
    id: 'apps',
    order: 10,
    getItems: () => [{ divided: true }, { label: '整理应用', action }, { divided: true }],
  })
  try {
    old()
    const button = dom.window.document.querySelector('button')!
    button.oncontextmenu = (event) => showMenu(event, [{ divided: true }, { label: '打开', action }], {
      type: 'shortcut',
      data: { appId: 'calculator' },
    })
    const click = () => button.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }))
    assert.equal(click(), false)
    assert.deepEqual(state.value?.items.map((item) => item.divided ? '|' : item.label), ['打开', '|', '整理应用', '|', '应用信息'])
    first()
    click()
    assert.deepEqual(state.value?.items.map((item) => item.divided ? '|' : item.label), ['打开', '|', '应用信息'])
    closeMenu(true)
    assert.equal(state.value, undefined)
    assert.equal(dom.window.document.activeElement, button)
  } finally {
    first()
    system()
    closeMenu()
    globalThis.HTMLElement = previous
    dom.window.close()
  }
})

test('context menus flip at viewport edges and stay inside the available margin', () => {
  assert.deepEqual(menuPosition(760, 550, 160, 100, 800, 600), { left: '600px', top: '450px' })
  assert.deepEqual(menuPosition(0, 0, 160, 100, 320, 520), { left: '10px', top: '10px' })
})
