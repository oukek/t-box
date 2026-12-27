<script setup lang="ts">
import type { AppWindow } from '../windows/windowWorkspace'
import { Modal } from '@t-box/ui-kit'
import FormControl from '@t-box/ui-kit/FormControl.vue'
import { computed, ref, watch } from 'vue'
import { automaticUpdates, savingUpdatePreference, setAutomaticUpdates } from '../../web-release/automaticUpdates'
import DocumentPanelSettings from './DocumentPanelSettings.vue'
import MenuBarSettings from './MenuBarSettings.vue'
import { chord, formatKey, menuLabels, menuOptions, visibleEntry } from './model'
import { bridge, quickPanels } from './panel'
import QuickSurface from './QuickSurface.vue'
import { useQuickCenter } from './useQuickCenter'
import { useWindowChrome } from './useWindowChrome'

const props = defineProps<{ topbar?: HTMLElement | null, windows: AppWindow[], launch: (id: string) => void }>()
useWindowChrome(() => props.topbar)
const { prefs, pins, documents, setSize, menuCatalog, hasMenuPanels, hasIsland, islandSettings, ordered, settings, tab, notice, failures, startup, checking, loginItem, captureSettings, openMacTools, keyboardSettings, bind } = useQuickCenter(() => props.windows, props.launch)
async function changeAutomaticUpdates(enabled: boolean) {
  if (!savingUpdatePreference.value && !await setAutomaticUpdates(enabled)) {
    notice.value = '无法保存自动更新设置，请稍后重试。'
  }
}
const sizing = ref('')
const documentRow = computed(() => documents.value.find((row) => row.id === sizing.value))
const tabs = computed(() => (['通用', '菜单栏', '弹窗内容', '全局快捷键'] as const).filter((name) => name !== '菜单栏' || hasMenuPanels.value))
const hasLauncher = computed(() => ordered.value.some((row) => row.id === 'launcher'))
const hasMacTools = computed(() => ordered.value.some((row) => row.nativePanel?.length))
const hasCapture = computed(() => ordered.value.some((row) => row.id === 'capture' && row.nativeMenu))
async function showPlugins() {
  try {
    await bridge?.postMessage({ method: 'plugins' })
    settings.value = false
  } catch {
    notice.value = '无法打开插件管理，请稍后再试'
  }
}
const rows = computed(() => {
  if (tab.value === '弹窗内容') {
    return ordered.value.filter((row) => visibleEntry(row, prefs.value.menu))
  }
  // Keep system controls ahead of the user's starred apps in shortcut settings.
  return [...ordered.value.filter((row) => !row.appId), ...ordered.value.filter((row) => row.appId)]
})
const recording = ref('')
watch(tab, () => {
  recording.value = ''
})
watch(settings, () => {
  sizing.value = ''
  recording.value = ''
})
watch(recording, (id, _, cleanup) => {
  if (!id) {
    return
  }
  const controller = new AbortController()
  const options = { capture: true, signal: controller.signal }
  const cancel = () => {
    recording.value = ''
  }
  window.addEventListener('keydown', capture, options)
  window.addEventListener('pointerdown', cancel, options)
  window.addEventListener('blur', cancel, options)
  cleanup(() => controller.abort())
}, { flush: 'sync' })
function capture(event: KeyboardEvent) {
  const id = recording.value
  if (!id || event.key === 'Tab') {
    recording.value = ''
    return
  }
  event.preventDefault()
  event.stopPropagation()
  if (['Control', 'Meta', 'Alt', 'Shift'].includes(event.key) || event.repeat) {
    return
  }
  recording.value = ''
  if (event.key === 'Escape') {
    return
  }
  const value = chord(event)
  if (!value) {
    notice.value = '请用 ⌘、⌃ 或 ⌥ 搭配字母、数字或空格，避开常用系统快捷键'
    return
  }
  bind(id, value)
}
function pin(id: string) {
  prefs.value.pins = pins.value.includes(id) ? pins.value.filter((value) => value !== id) : [...pins.value, id]
}
function move(id: string, step: number) {
  const list = rows.value.filter((item) => pins.value.includes(item.id)).map((item) => item.id)
  const index = list.indexOf(id)
  if (index + step >= 0 && index + step < list.length) {
    const other = list[index + step]
    prefs.value.pins = pins.value.map((value) => value === id ? other : value === other ? id : value)
  }
}
</script>

<template>
  <QuickSurface
    v-for="panel in quickPanels"
    :key="panel.key"
    :window-key="panel.key"
  />
  <Modal
    :open="settings"
    title="菜单栏与快捷键"
    @close="settings = false"
  >
    <div v-if="settings" class="quick-settings">
      <nav aria-label="快捷中心设置">
        <button
          v-for="name in tabs"
          :key="name"
          :aria-pressed="tab === name"
          @click="tab = name"
        >{{ name }}</button>
      </nav>
      <template v-if="tab === '通用'">
        <div v-if="hasLauncher" class="quick-launcher-settings">
          <div>
            <strong>快速启动</strong>
            <p>输入应用或插件名预览，搜索“方舟”打开主窗口。</p>
          </div>
          <div>
            <button class="button" @click="tab = '全局快捷键'">
              {{ failures.includes('launcher') ? '快捷键冲突，重新设置' : formatKey(prefs.keys.launcher) || '设置快捷键' }}
            </button>
            <button class="button" @click="showPlugins">管理插件</button>
          </div>
        </div>
        <div v-if="hasMacTools" class="quick-launcher-settings">
          <div>
            <strong>Mac 工具</strong>
            <p>查看内存排行、网速和硬件状态，检查可清理的文件或管理应用。</p>
          </div>
          <div>
            <button class="button" @click="tab = '菜单栏'">选择菜单栏指标</button>
            <button class="button" @click="openMacTools">打开 Mac 工具</button>
          </div>
        </div>
        <div v-if="hasIsland" class="quick-launcher-settings">
          <div>
            <strong>方舟灵动岛</strong>
            <p>在内建屏幕的刘海处悬停查看摘要，点按展开。可更换板块、快捷操作或关闭灵动岛。</p>
          </div>
          <div>
            <button class="button" @click="tab = '全局快捷键'">
              {{ failures.includes('island') ? '快捷键冲突，重新设置' : formatKey(prefs.keys.island) || '设置快捷键' }}
            </button>
            <button class="button" @click="islandSettings">自定灵动岛</button>
          </div>
        </div>
        <div v-if="hasCapture" class="quick-launcher-settings">
          <div>
            <strong>截图与录屏</strong>
            <p>框选后回车复制图片，按 G 录制 MP4。截图取字在本机处理，翻译仅发送你确认的文字。</p>
          </div>
          <div>
            <button class="button" @click="tab = '全局快捷键'">
              {{ failures.includes('capture') ? '快捷键冲突，重新设置' : formatKey(prefs.keys.capture) || '设置快捷键' }}
            </button>
            <button class="button" @click="captureSettings">截图与录屏设置</button>
          </div>
        </div>
        <div
          v-for="row in documents"
          :key="row.id"
          class="quick-launcher-settings"
        >
          <div>
            <strong>{{ row.title }}</strong>
            <p>{{ row.size ? row.size.width + ' × ' + row.size.height + ' 点' : '记住上次的窗口大小和位置' }}</p>
          </div>
          <div>
            <button class="button" @click="tab = '全局快捷键'">
              {{ failures.includes(row.id) ? '快捷键冲突，重新设置' : formatKey(prefs.keys[row.id]) || '设置快捷键' }}
            </button>
            <button class="button" @click="sizing = row.id">窗口大小</button>
          </div>
        </div>
        <template v-if="automaticUpdates !== undefined">
          <label>
            <FormControl
              type="checkbox"
              :disabled="savingUpdatePreference"
              :model-value="automaticUpdates"
              @update:model-value="changeAutomaticUpdates(!!$event)"
            /> 自动更新并重启方舟
          </label>
          <p>主窗口关闭或最小化后，或切到其他应用 5 分钟后，方舟会在空闲时安装更新并在后台重启。此设置对这台 Mac 的当前系统用户生效。</p>
        </template>
        <label><FormControl v-model="prefs.enabled" type="checkbox" /> 在 macOS 菜单栏显示方舟</label>
        <label><FormControl v-model="prefs.dockVisible" type="checkbox" /> 在 macOS 的 Dock 中显示方舟</label>
        <p>默认从菜单栏或全局快捷键唤起。也可以在“应用程序”中再次打开方舟。</p>
        <label>
          <FormControl
            type="checkbox"
            :disabled="checking || !startup || startup === 'unsupported'"
            :model-value="startup === 'on' || startup === 'approval'"
            @update:model-value="loginItem(!!$event)"
          /> 登录 Mac 时自动启动方舟
        </label>
        <p v-if="startup === 'unsupported'">需要 macOS 13 或更高版本，并从安装的方舟应用启动。</p>
        <p v-else>登录项对当前 Mac 用户生效。菜单栏和快捷键偏好按方舟账号保存在本机。</p>
        <button
          v-if="startup === 'approval'"
          class="button"
          @click="bridge?.postMessage({ method: 'approval' })"
        >前往系统设置允许登录项</button>
      </template>
      <MenuBarSettings
        v-else-if="tab === '菜单栏'"
        v-model="prefs.menuBar"
        :catalog="menuCatalog"
      />
      <template v-else-if="tab === '弹窗内容'">
        <div class="quick-options">
          <label v-for="(label, key) in menuLabels" :key="key">
            <FormControl v-model="prefs.menu[key]" type="checkbox" /> {{ label }}
          </label>
        </div>
        <button class="button" @click="prefs.menu = menuOptions(), prefs.pins = undefined">恢复默认内容和顺序</button>
        <p>星标入口按下方顺序显示。搜索还会包含已开启类别中未加星标的入口。设置按钮始终保留。</p>
      </template>
      <p v-else>方舟运行时，快捷键在其他软件中也可用。点击录入后按下组合键，Esc 取消。</p>
      <div
        v-for="row in tab === '通用' || tab === '菜单栏' ? [] : rows"
        :key="row.id"
        class="quick-row"
      >
        <strong>{{ row.title }}</strong>
        <template v-if="tab === '弹窗内容'">
          <button
            :aria-label="'置顶 ' + row.title"
            :aria-pressed="pins.includes(row.id)"
            @click="pin(row.id)"
          >{{ pins.includes(row.id) ? '★' : '☆' }}</button>
          <template v-if="pins.includes(row.id)">
            <button aria-label="上移" @click="move(row.id, -1)">↑</button>
            <button aria-label="下移" @click="move(row.id, 1)">↓</button>
          </template>
        </template>
        <template v-else>
          <template v-if="row.id === 'launcher' && row.defaultKey">
            <button
              v-if="row.systemUsesDefaultKey && prefs.keys[row.id] === row.defaultKey"
              class="shortcut-help"
              :title="'macOS 也在使用 ' + formatKey(row.defaultKey) + '，点击检查输入法快捷键'"
              @click="keyboardSettings"
            >检查系统快捷键</button>
            <button
              v-if="prefs.keys[row.id] !== row.defaultKey || failures.includes(row.id)"
              class="shortcut-help"
              @click="bind(row.id, row.defaultKey)"
            >{{ failures.includes(row.id) && prefs.keys[row.id] === row.defaultKey ? '重试' : '使用' }} {{ formatKey(row.defaultKey) }}</button>
          </template>
          <button
            class="record"
            :class="{ listening: recording === row.id }"
            :disabled="row.id === 'menu' && !prefs.enabled"
            :aria-label="'录入 ' + row.title + ' 快捷键'"
            @click="recording = row.id"
          >{{ recording === row.id ? '请按组合键' : failures.includes(row.id) ? '已冲突，重录' : formatKey(prefs.keys[row.id]) || '录入' }}</button>
        </template>
        <button
          v-if="tab === '全局快捷键' && prefs.keys[row.id]"
          :aria-label="'清除 ' + row.title"
          @click="bind(row.id, '')"
        >×</button>
      </div>
    </div>
  </Modal>
  <DocumentPanelSettings
    v-if="settings && documentRow"
    :key="documentRow.id"
    v-bind="documentRow"
    @change="setSize(sizing, $event)"
    @close="sizing = ''"
  />
  <Modal
    :open="!!notice"
    title="快捷中心"
    @close="notice = ''"
  >
    <p>{{ notice }}</p>
    <button class="button button-primary" @click="notice = ''">知道了</button>
  </Modal>
</template>

<style scoped>
.quick-settings {
  max-height: 65vh;
  overflow: auto;
}
.quick-launcher-settings {
  display: grid;
  gap: 10px;
  padding: 12px;
  margin: 4px 0 10px;
  border: 1px solid #16877e30;
  border-radius: 12px;
  background: #16877e0c;
}
.quick-launcher-settings p {
  margin: 4px 0 0;
}
.quick-launcher-settings > div:last-child {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.quick-settings nav {
  position: sticky;
  top: 0;
  z-index: 1;
  display: flex;
  gap: 4px;
  margin-bottom: 12px;
  padding: 4px;
  border-radius: 10px;
  background: var(--surface-muted, #f2f5f6);
}
.quick-settings nav button {
  flex: 1;
  border: 0;
  color: inherit;
  background: transparent;
  border-radius: 7px;
  padding: 7px 0;
}
.quick-settings nav [aria-pressed='true'] {
  background: #16877e22;
  font-weight: 600;
}
.quick-options {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  margin-bottom: 10px;
}
.quick-settings label,
.quick-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 0;
}
.quick-settings p {
  color: var(--muted);
  font-size: 13px;
  line-height: 1.6;
}
.quick-row {
  border-top: 1px solid var(--border, #8883);
  flex-wrap: wrap;
}
.quick-row strong {
  margin-right: auto;
  font-size: 14px;
  overflow-wrap: anywhere;
}
.quick-row button {
  padding: 5px 7px;
  border-radius: 7px;
  color: inherit;
  background: transparent;
  border: 1px solid transparent;
}
.quick-row button:hover,
.quick-row .listening {
  background: #16877e18;
}
.quick-row .record {
  min-width: 86px;
  border-color: #8885;
}
.quick-row .shortcut-help {
  color: var(--accent, #16877e);
  font-size: 13px;
}
.quick-row [aria-pressed='true'] {
  color: #cf8912;
}
</style>

<style>
.desktop-topbar.ark-window-menu {
  position: fixed;
  inset: 0 0 auto;
  -webkit-user-select: none;
  user-select: none;
  height: 44px;
  max-width: none;
  padding: 0 16px 0 91px;
  background: linear-gradient(110deg, rgb(17 45 55 / 73%), rgb(22 38 55 / 58%));
  border-bottom: 1px solid rgb(255 255 255 / 15%);
  backdrop-filter: blur(28px) saturate(140%);
  -webkit-backdrop-filter: blur(28px) saturate(140%);
}
.desktop-topbar.ark-window-menu:not(.desktop-topbar--menu) :is(.desktop-action, .desktop-account) {
  min-height: 32px;
  min-width: 32px;
  padding: 3px 8px;
  border: 0;
  background: transparent;
  backdrop-filter: none;
}
.desktop-topbar.ark-window-menu:not(.desktop-topbar--menu) .desktop-brand-mark {
  width: 23px;
  height: 23px;
}
.ark-window-menu .desktop-topbar__identity::before {
  content: '';
  width: 1px;
  height: 15px;
  background: rgb(255 255 255 / 20%);
}
.ark-window-menu .desktop-topbar__identity {
  gap: 8px;
}
@media (max-width: 940px) {
  .ark-window-menu .desktop-topbar__actions {
    gap: 3px;
  }
  .ark-window-menu .desktop-account > span:last-child {
    max-width: 58px;
  }
}
@media (prefers-reduced-transparency: reduce) {
  .desktop-topbar.ark-window-menu {
    background: #173448;
  }
}
</style>
