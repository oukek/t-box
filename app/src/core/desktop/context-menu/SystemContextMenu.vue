<script setup lang="ts">
import type { ContextMenuAction, ContextMenuItem } from './useContextMenu'
import { AppIcon } from '@t-box/ui-kit'
import { computed, nextTick, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import { menuPosition, normalizeMenuItems, useContextMenu } from './useContextMenu'

const { state, closeMenu } = useContextMenu()
const menu = useTemplateRef<HTMLElement>('menu')
const submenu = useTemplateRef<HTMLElement>('submenu')
const position = ref<{ left: string, top: string }>()
const submenuPosition = ref<{ left: string, top: string }>()
const activeGroup = ref<number>()
const activeButton = ref<HTMLButtonElement>()
const target = computed(() => state.value?.trigger?.closest('dialog[open]') ?? 'body')
const items = computed(() => state.value?.items ?? [])
const group = computed(() => {
  const item = items.value[activeGroup.value ?? -1]
  return item && !item.divided && item.children ? item : undefined
})
const children = computed(() => normalizeMenuItems(group.value?.children ?? []))

function menuButtons(container: HTMLElement | null) {
  return [...(container?.querySelectorAll<HTMLButtonElement>(':scope > .menu-row > button:not(:disabled)') ?? [])]
}

watch(state, async (opening) => {
  activeGroup.value = undefined
  activeButton.value = undefined
  position.value = undefined
  submenuPosition.value = undefined
  if (!opening) {
    return
  }
  await nextTick()
  if (state.value !== opening || !menu.value) {
    return
  }
  position.value = menuPosition(opening.x, opening.y, menu.value.offsetWidth, menu.value.offsetHeight, innerWidth, innerHeight)
  await nextTick()
  if (state.value === opening) {
    (menuButtons(menu.value)[0] ?? menu.value)?.focus({ preventScroll: true })
  }
}, { flush: 'post' })

async function showSubmenu(item: ContextMenuItem, index: number, button: HTMLButtonElement, keyboard = false) {
  if (item.divided || item.disabled || !item.children?.length) {
    activeGroup.value = undefined
    activeButton.value = undefined
    return
  }
  activeButton.value = button
  activeGroup.value = index
  const opening = state.value
  await nextTick()
  const panel = submenu.value
  if (!panel || opening !== state.value || activeButton.value !== button) {
    return
  }
  const rect = button.getBoundingClientRect()
  const width = panel.offsetWidth
  const left = rect.right + width + 10 <= innerWidth ? rect.right : rect.left - width
  const top = Math.min(rect.top - 5, innerHeight - panel.offsetHeight - 10)
  submenuPosition.value = { left: `${Math.max(10, left)}px`, top: `${Math.max(10, top)}px` }
  if (keyboard) {
    await nextTick()
    if (opening === state.value && activeButton.value === button) {
      menuButtons(panel)[0]?.focus({ preventScroll: true })
    }
  }
}

function select(item: ContextMenuAction) {
  if (!item.disabled) {
    closeMenu()
    void item.action()
  }
}
function clickItem(item: ContextMenuItem, index: number, event: MouseEvent) {
  if (item.divided) {
    return
  }
  if (item.children) {
    void showSubmenu(item, index, event.currentTarget as HTMLButtonElement, true)
  } else {
    select(item)
  }
}

function onKeys(event: KeyboardEvent) {
  const inSubmenu = !!submenu.value?.contains(event.target as Node)
  const buttons = menuButtons(inSubmenu ? submenu.value : menu.value)
  const index = buttons.indexOf(event.target as HTMLButtonElement)
  if (event.key === 'Escape' || event.key === 'Tab') {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
    }
    closeMenu(true)
  } else if (event.key === 'ArrowLeft' && inSubmenu) {
    event.preventDefault()
    activeGroup.value = undefined
    activeButton.value?.focus({ preventScroll: true })
  } else if (event.key === 'ArrowRight' && !inSubmenu && index >= 0) {
    const button = buttons[index]!
    const key = Number(button.dataset.menuIndex)
    const item = items.value[key]
    if (item && !item.divided && item.children) {
      event.preventDefault()
      void showSubmenu(item, key, button, true)
    }
  } else if (buttons.length && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    event.preventDefault()
    const last = buttons.length - 1
    const next = event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? last
        : event.key === 'ArrowDown' ? (index + 1) % buttons.length : index <= 0 ? last : index - 1
    buttons[next]?.focus({ preventScroll: true })
  }
}
function dismissOutside(event: Event) {
  if (!menu.value?.contains(event.target as Node) && !submenu.value?.contains(event.target as Node)) {
    closeMenu()
  }
}
function dismiss() {
  closeMenu()
}
function dismissFromFrame() {
  if (document.activeElement instanceof HTMLIFrameElement) {
    dismiss()
  }
}

onMounted(() => {
  window.addEventListener('pointerdown', dismissOutside, true)
  window.addEventListener('contextmenu', dismissOutside, true)
  window.addEventListener('wheel', dismissOutside, true)
  window.addEventListener('resize', dismiss)
  window.addEventListener('blur', dismissFromFrame)
})
onUnmounted(() => {
  dismiss()
  window.removeEventListener('pointerdown', dismissOutside, true)
  window.removeEventListener('contextmenu', dismissOutside, true)
  window.removeEventListener('wheel', dismissOutside, true)
  window.removeEventListener('resize', dismiss)
  window.removeEventListener('blur', dismissFromFrame)
})
</script>

<template>
  <Teleport :to="target">
    <div
      v-if="state"
      ref="menu"
      class="system-context-menu"
      role="menu"
      aria-label="快捷菜单"
      tabindex="-1"
      :style="[position, { visibility: position ? undefined : 'hidden' }]"
      @keydown="onKeys"
      @contextmenu.prevent
    >
      <template v-for="(item, index) in items" :key="index">
        <div
          v-if="item.divided"
          class="menu-divider"
          role="separator"
        />
        <div
          v-else
          class="menu-row"
          role="none"
        >
          <button
            type="button"
            :role="item.checked === undefined ? 'menuitem' : 'menuitemradio'"
            :aria-checked="item.checked"
            :aria-haspopup="item.children ? 'menu' : undefined"
            :aria-expanded="item.children ? activeGroup === index : undefined"
            :disabled="item.disabled"
            :class="{ 'is-danger': item.danger, 'is-active': activeGroup === index }"
            :data-menu-index="index"
            @pointerenter="(event) => event.pointerType === 'mouse' && showSubmenu(item, index, event.currentTarget as HTMLButtonElement)"
            @click="clickItem(item, index, $event)"
          >
            <span class="menu-icon" aria-hidden="true">
              <AppIcon
                v-if="item.checked || typeof item.icon === 'string'"
                :name="item.checked ? 'check' : String(item.icon)"
                :size="16"
              />
              <component :is="item.icon" v-else-if="item.icon" />
            </span>
            <span class="menu-label">{{ item.label }}</span>
            <AppIcon
              v-if="item.children"
              class="submenu-icon"
              name="right"
              :size="12"
            />
          </button>
        </div>
      </template>
    </div>
    <div
      v-if="state && activeGroup !== undefined"
      ref="submenu"
      class="system-context-menu"
      role="menu"
      :aria-label="group?.label"
      :style="[submenuPosition, { visibility: submenuPosition ? undefined : 'hidden' }]"
      @keydown="onKeys"
      @contextmenu.prevent
    >
      <template v-for="(item, index) in children" :key="index">
        <div
          v-if="item.divided"
          class="menu-divider"
          role="separator"
        />
        <div
          v-else
          class="menu-row"
          role="none"
        >
          <button
            type="button"
            :role="item.checked === undefined ? 'menuitem' : 'menuitemradio'"
            :aria-checked="item.checked"
            :disabled="item.disabled"
            :class="{ 'is-danger': item.danger }"
            @click="select(item)"
          >
            <span class="menu-icon" aria-hidden="true">
              <AppIcon
                v-if="item.checked || typeof item.icon === 'string'"
                :name="item.checked ? 'check' : String(item.icon)"
                :size="16"
              />
              <component :is="item.icon" v-else-if="item.icon" />
            </span>
            <span class="menu-label">{{ item.label }}</span>
          </button>
        </div>
      </template>
    </div>
  </Teleport>
</template>

<style scoped>
.system-context-menu {
  position: fixed;
  z-index: 99999;
  min-width: 160px;
  max-width: calc(100vw - 20px);
  max-height: calc(100dvh - 20px);
  overflow: auto;
  background: linear-gradient(135deg, #ffffff2e, transparent 42%), linear-gradient(180deg, #ffffffe0, #f6f8fbe0);
  backdrop-filter: blur(14px);
  border: 0.5px solid #0000001a;
  border-radius: 8px;
  padding: 5px;
  box-shadow: 0 10px 30px #0000001a;
  color: #333;
  user-select: none;
  outline: none;
}
.menu-row > button {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  background: transparent;
  color: inherit;
  border: 0;
  border-radius: 5px;
  text-align: left;
  cursor: pointer;
  font-size: 13px;
  line-height: 16px;
}
.menu-row > button.is-danger {
  color: #d9231b;
}
.menu-row > button:is(:hover, :focus-visible, .is-active):not(:disabled) {
  background: #007aff;
  color: white;
  outline: none;
}
.menu-row > button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.menu-icon {
  display: grid;
  place-items: center;
  flex: 0 0 16px;
  height: 16px;
}
.menu-icon :deep(svg) {
  width: 16px;
  height: 16px;
}
.menu-label {
  flex: 1;
}
.menu-divider {
  height: 0.5px;
  background: #00000013;
  margin: 4px 0;
}
</style>
