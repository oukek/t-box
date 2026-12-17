<script setup lang="ts">
import type { DesktopApplication } from '@t-box/shared'
import { desktopIconSizes } from '@t-box/app-contracts'
import { moveDesktopApp } from '@t-box/shared'
import { AppIcon, Modal } from '@t-box/ui-kit'
import LauncherIcon from '@t-box/ui-kit/LauncherIcon.vue'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { repairInstallation } from '../../../core/app-runtime/catalog'
import { canOpenMarket, isDiscoverable } from '../../../core/app-runtime/entryPoints'
import { getApplication, presentApplication } from '../../../core/applications'
import { useContextMenu, useContextMenuProvider } from '../../../core/desktop/context-menu/useContextMenu'
import {
  openApplication,
  openApplicationCapabilities,
  openMarket,
} from '../../../core/navigation'
import { isNativeIos } from '../../../core/platform'
import { preferences, setPreference } from '../../../core/preferences'
import { identity } from '../../../core/session'
import { hasWindowBar } from '../../../core/viewport'
import DesktopClock from '../DesktopClock.vue'
import { useAppDrag } from './useAppDrag'
import { useDesktop } from './useDesktop'

const desktop = useDesktop()
const desktopShell = !!window.__TBOX_DESKTOP_KEY__
const iconStyle = computed(() => {
  const size = desktopIconSizes[preferences.iconSize]
  return {
    '--desktop-icon-size': `${size.pixels}px`,
  }
})
const editing = ref(false)
const order = ref<string[]>([])
const info = ref<DesktopApplication | null>(null)
const repairing = ref(false)
const repairError = ref('')
async function repair(appId: string) {
  repairing.value = true
  repairError.value = ''
  try {
    await repairInstallation(appId)
    desktop.retry()
    info.value = null
  } catch (cause) {
    repairError.value = cause instanceof Error ? cause.message : '修复失败，请重试'
  } finally {
    repairing.value = false
  }
}
const apps = computed(() =>
  order.value.flatMap((id) => {
    const entry = desktop.state.applications.find((x) => x.manifest.id === id)
    return entry && isDiscoverable(id) && getApplication(id)
      ? [{ ...entry, manifest: presentApplication(entry.manifest) }]
      : []
  }),
)
const viewportWidth = ref(innerWidth)
const shelf = ref<HTMLElement>()
const shelfHeight = ref(0)
let observer: ResizeObserver | undefined
const measure = () => {
  viewportWidth.value = innerWidth
  shelfHeight.value = shelf.value?.clientHeight ?? 0
}
onMounted(() => {
  observer = new ResizeObserver(measure)
  if (shelf.value) {
    observer.observe(shelf.value)
  }
  window.addEventListener('resize', measure)
  measure()
})
onBeforeUnmount(() => {
  observer?.disconnect()
  window.removeEventListener('resize', measure)
})
const narrow = computed(() => viewportWidth.value <= 620)
const capacity = computed(() => {
  const size = desktopIconSizes[preferences.iconSize].pixels
  const wide = viewportWidth.value >= 1024
  const gap = wide && hasWindowBar.value ? 40 : 12
  const rowHeight = wide && hasWindowBar.value ? size + 38 + gap : size + 42
  const rows = Math.max(1, Math.min(narrow.value ? 4 : wide ? 3 : 2, Math.floor((shelfHeight.value + gap) / rowHeight)))
  return (narrow.value ? 4 : wide ? 6 : 5) * rows
})
const page = ref(0)
const pages = computed(() => Math.max(1, Math.ceil(apps.value.length / capacity.value)))
const visibleApps = computed(() => editing.value ? apps.value : apps.value.slice(page.value * capacity.value, (page.value + 1) * capacity.value))
watch(pages, (count) => {
  page.value = Math.min(page.value, count - 1)
})
function turn(delta: number) {
  if (!editing.value) {
    page.value = Math.max(0, Math.min(pages.value - 1, page.value + delta))
  }
}
let touch: Touch | undefined
let swipeEnded = -Infinity
function startSwipe(event: TouchEvent) {
  touch = event.touches.length === 1 ? event.touches[0] : undefined
}
function endSwipe(event: TouchEvent) {
  if (touch && !editing.value && event.changedTouches[0]?.identifier === touch.identifier) {
    const dx = event.changedTouches[0].clientX - touch.clientX
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(event.changedTouches[0].clientY - touch.clientY)) {
      swipeEnded = performance.now()
      turn(dx < 0 ? 1 : -1)
    }
  }
  touch = undefined
}
const sort = useAppDrag(
  order,
  editing,
  () => desktop.state.ready,
  desktop.reorder,
  () => desktop.device.value === 'pc',
)
watch(
  () => desktop.state.appIds,
  (ids) => {
    if (sort.drag.appId) {
      sort.cancel()
    }
    order.value = [...ids]
  },
  { immediate: true },
)
watch([viewportWidth, () => preferences.iconSize], sort.cancel)
watch([desktop.device, () => identity.user?.id], () => {
  sort.cancel()
  editing.value = false
  info.value = null
  order.value = [...desktop.state.appIds]
})
const draggedApp = computed(() =>
  apps.value.find((x) => x.manifest.id === sort.drag.appId),
)
function launch(app: DesktopApplication) {
  if (sort.consumeClick() || performance.now() - swipeEnded < 350) {
    return
  }
  if (editing.value || (app.installation.status && app.installation.status !== 'active')) {
    repairError.value = ''
    info.value = app
  } else {
    void openApplication({ appId: app.manifest.id })
  }
}
function finish() {
  sort.cancel()
  editing.value = false
}
function beginEditing() {
  if (desktop.state.ready) {
    editing.value = true
  }
}
const { showMenu, closeMenu } = useContextMenu()
useContextMenuProvider({
  id: 'desktop-launcher',
  getItems(context) {
    if (context.type !== 'empty') {
      return []
    }
    return [
      {
        label: desktopShell ? '图标大小' : '查看',
        children: (['large', 'medium', 'small'] as const).map((size) => ({
          label: `${desktopIconSizes[size].label}图标`,
          checked: preferences.iconSize === size,
          action: () => setPreference('iconSize', size),
        })),
      },
      { label: editing.value ? '完成整理' : '整理应用', icon: 'apps', disabled: !desktop.state.ready, action: editing.value ? finish : beginEditing },
      ...(desktopShell ? [{ label: '刷新桌面', icon: 'refresh', disabled: !desktop.canRefresh, action: desktop.refresh }] : []),
    ]
  },
})
useContextMenuProvider({
  id: 'desktop-shortcut',
  order: 100,
  getItems(context) {
    if (context.type !== 'shortcut') {
      return []
    }
    const app = apps.value.find(({ manifest }) => manifest.id === context.data.appId)
    return app
      ? [
          { label: '应用信息', icon: 'info', action: () => {
            repairError.value = ''
            info.value = app
          } },
          { label: '整理应用', icon: 'apps', disabled: editing.value || !desktop.state.ready, action: beginEditing },
        ]
      : []
  },
})
watch(desktop.device, () => closeMenu())

function iconContextMenu(event: MouseEvent | KeyboardEvent, app: DesktopApplication) {
  if ((event as PointerEvent).pointerType === 'touch') {
    event.preventDefault()
    event.stopPropagation()
    beginEditing()
    return
  }
  showMenu(event, [{
    label: '打开',
    icon: 'right',
    disabled: !!(app.installation.status && app.installation.status !== 'active'),
    action: async () => {
      await openApplication({ appId: app.manifest.id })
    },
  }], { type: 'shortcut', data: { appId: app.manifest.id } })
}
function desktopClick(event: MouseEvent) {
  if (editing.value && event.target instanceof Element && !event.target.closest('.desktop-grid, .desktop-control, dialog, .desktop-feedback')) {
    finish()
  }
}
function move(appId: string, direction: number) {
  const target = order.value[order.value.indexOf(appId) + direction]
  if (!target || !desktop.state.ready) {
    return
  }
  order.value = moveDesktopApp(order.value, appId, target)
  desktop.reorder(order.value)
}
function keyboard(event: KeyboardEvent, app: DesktopApplication) {
  if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
    iconContextMenu(event, app)
    return
  }
  if (event.key === 'F2') {
    event.preventDefault()
    beginEditing()
    return
  }
  if (!editing.value || !['ArrowLeft', 'ArrowRight'].includes(event.key)) {
    return
  }
  event.preventDefault()
  move(app.manifest.id, event.key === 'ArrowLeft' ? -1 : 1)
}
const status = computed(() =>
  desktop.state.saving
    ? '正在保存排序…'
    : desktop.state.loading
      ? '正在同步桌面…'
      : '',
)
</script>

<template>
  <section
    class="os-desktop"
    :style="iconStyle"
    aria-label="OS 应用桌面"
    :class="{ 'is-editing': editing }"
    @keydown.esc="finish"
    @click="desktopClick"
  >
    <div class="desktop-controls">
      <button
        v-if="editing || hasWindowBar"
        class="desktop-control"
        :class="{ 'is-done': editing }"
        :disabled="!desktop.state.ready"
        @click="editing ? finish() : beginEditing()"
      >{{ editing ? '完成' : '整理应用' }}</button>
      <slot v-if="!editing" name="controls" />
    </div>
    <p id="desktop-launch-help" class="sr-only">{{ desktop.device.value === "pc" ? "可用鼠标直接拖动图标，触控时长按整理。" : "长按图标进入整理后可拖动排序。" }} 使用键盘时按 F2 进入整理，按 Esc 退出。</p>
    <DesktopClock v-if="!hasWindowBar" />
    <div
      v-if="desktop.state.error"
      class="desktop-feedback"
      role="alert"
    >
      <AppIcon name="warning" :size="16" /><span>{{ desktop.state.error }}</span><button @click="desktop.retry">重试</button>
    </div>
    <div
      ref="shelf"
      class="desktop-shelf"
      @touchstart.passive="startSwipe"
      @touchend.passive="endSwipe"
      @touchcancel="touch = undefined"
      @keydown.left="turn(-1)"
      @keydown.right="turn(1)"
    >
      <TransitionGroup
        name="desktop-app"
        tag="div"
        class="desktop-grid"
        role="list"
        aria-label="已安装应用"
        @dragstart.prevent
        @pointermove="sort.move"
        @pointerup="sort.end"
        @pointercancel="sort.cancel"
        @lostpointercapture="sort.lost"
        @pointerleave="sort.leave"
        @touchmove="sort.touchMove"
      >
        <article
          v-for="app in visibleApps"
          :key="app.manifest.id"
          role="listitem"
          class="desktop-app"
          :class="{ 'is-dragging': sort.drag.appId === app.manifest.id, 'is-drop-slot': sort.drag.valid && sort.drag.appId === app.manifest.id }"
          :data-app-id="app.manifest.id"
        >
          <button
            class="desktop-app-launch"
            :aria-label="
              editing
                ? `整理${app.manifest.name}，左右方向键移动`
                : `打开${app.manifest.name}`
            "
            :aria-describedby="editing ? 'desktop-sort-help' : 'desktop-launch-help'"
            @pointerdown="sort.start($event, app.manifest.id)"
            @keydown="keyboard($event, app)"
            @click="launch(app)"
            @contextmenu="iconContextMenu($event, app)"
          >
            <LauncherIcon
              :app-id="app.manifest.id"
              :icon="app.manifest.icon"
              :icon-asset="app.manifest.iconAsset"
              :icon-variant="app.manifest.iconVariant"
            />
            <span class="desktop-app-name">{{ app.manifest.name }}</span>
            <small v-if="app.installation.status && app.installation.status !== 'active'" class="desktop-app-state">{{ app.installation.status === 'installing' ? '准备中…' : '暂不可用' }}</small>
          </button>
          <button
            v-if="editing"
            class="desktop-app-info"
            :aria-label="`${app.manifest.name}应用信息`"
            @click.stop="info = app"
          >
            <AppIcon name="info" :size="13" />
          </button>
        </article>
      </TransitionGroup>
    </div>
    <footer v-if="pages > 1 && !editing" class="desktop-bottom">
      <nav aria-label="桌面分页">
        <button
          :disabled="page === 0"
          aria-label="上一页"
          @click="turn(-1)"
        >‹</button>
        <span aria-live="polite">{{ page + 1 }} / {{ pages }}</span>
        <button
          :disabled="page === pages - 1"
          aria-label="下一页"
          @click="turn(1)"
        >›</button>
      </nav>
    </footer>
    <p
      v-if="status || editing"
      class="desktop-sort-hint"
      aria-live="polite"
    >
      {{ status || "拖动图标调整顺序，或点图标查看更多操作" }}
    </p>
    <p
      v-if="editing"
      id="desktop-sort-help"
      class="desktop-footnote"
    >
      {{ desktop.device.value === "mobile" ? "移动端" : "PC" }}桌面单独保存 ·
      系统应用不可卸载
    </p>
    <div
      v-if="draggedApp"
      class="desktop-drag-ghost"
      :style="{
        ...iconStyle,
        left: `${sort.drag.x}px`,
        top: `${sort.drag.y}px`,
      }"
    >
      <LauncherIcon
        :app-id="draggedApp.manifest.id"
        :icon="draggedApp.manifest.icon"
        :icon-asset="draggedApp.manifest.iconAsset"
        :icon-variant="draggedApp.manifest.iconVariant"
      /><span>{{ draggedApp.manifest.name }}</span>
    </div>
    <Modal
      :open="Boolean(info)"
      :title="info?.manifest.name || '应用信息'"
      @close="info = null"
    >
      <div v-if="info" class="desktop-app-details">
        <div class="desktop-detail-identity">
          <LauncherIcon
            :app-id="info.manifest.id"
            :icon="info.manifest.icon"
            :icon-asset="info.manifest.iconAsset"
            :icon-variant="info.manifest.iconVariant"
          />
          <div>
            <strong>{{ info.manifest.name }}</strong>
            <p>{{ info.manifest.description }}</p>
          </div>
        </div>
        <dl>
          <div><dt>状态</dt><dd>{{ info.installation.status === 'installing' ? '正在安装' : info.installation.status === 'failed' ? '暂不可用' : '已安装' }}</dd></div>
          <div>
            <dt>类型</dt>
            <dd>
              {{
                info.installation.kind === "system" ? "系统应用" : "用户应用"
              }}
            </dd>
          </div>
          <div>
            <dt>版本</dt>
            <dd>{{ info.manifest.version }}</dd>
          </div>
          <div v-if="!isNativeIos()">
            <dt>AI 能力</dt>
            <dd>{{ info.aiAvailable ? "可在 AI 对话中使用" : "独立使用" }}</dd>
          </div>
        </dl>
        <p
          v-if="info.installation.error || repairError"
          class="form-error"
          role="alert"
        >{{ repairError || info.installation.error }}</p>
        <button
          v-if="info.installation.status && info.installation.status !== 'active'"
          class="button button-primary"
          :disabled="repairing"
          @click="repair(info.manifest.id)"
        >{{ repairing ? '正在重试…' : '重试安装' }}</button>
        <button
          v-if="!isNativeIos() && info.aiAvailable"
          class="button button-secondary desktop-capabilities"
          @click="
            openApplicationCapabilities(info.manifest.id);
            info = null;
          "
        >
          查看工具与技能<AppIcon name="right" :size="15" />
        </button>
        <div v-if="editing" class="desktop-move-actions">
          <button
            class="button button-secondary"
            :disabled="
              order.indexOf(info.manifest.id) === 0 || !desktop.state.ready
            "
            @click="move(info.manifest.id, -1)"
          > 向前移动</button><button
            class="button button-secondary"
            :disabled="
              order.indexOf(info.manifest.id) === order.length - 1
                || !desktop.state.ready
            "
            @click="move(info.manifest.id, 1)"
          >
            向后移动
          </button>
        </div>
        <button
          v-if="info.installation.uninstallable && canOpenMarket(info.manifest.id)"
          class="button button-secondary"
          @click="
            openMarket(info.manifest.id);
            info = null;
          "
        >
          管理应用
        </button>
        <div class="desktop-uninstall">
          <AppIcon name="lock" :size="16" /><span>{{
            info.installation.kind === "system"
              ? "系统应用不可卸载"
              : "可在应用市场管理与卸载"
          }}</span>
        </div>
      </div>
    </Modal>
  </section>
</template>
