<script setup lang="ts">
import type { AppWindow } from '../windows/windowWorkspace'
import { Modal } from '@t-box/ui-kit'
import FormControl from '@t-box/ui-kit/FormControl.vue'
import { computed, ref, watch } from 'vue'
import { chord, formatKey, menuLabels, menuOptions, visibleEntry } from './model'
import { bridge, panel } from './panel'
import QuickSurface from './QuickSurface.vue'
import { useQuickCenter } from './useQuickCenter'

const props = defineProps<{ windows: AppWindow[], launch: (id: string) => void }>()
const { prefs, pins, ordered, settings, notice, failures, startup, checking, loginItem, bind } = useQuickCenter(() => props.windows, props.launch)
const tabs = ['通用', '弹窗内容', '全局快捷键'] as const
const tab = ref<typeof tabs[number]>('通用')
const rows = computed(() => tab.value === '弹窗内容'
  ? ordered.value.filter((row) => visibleEntry(row, prefs.value.menu))
  : ordered.value)
const recording = ref('')
watch(tab, () => {
  recording.value = ''
})
watch(settings, () => {
  tab.value = '通用'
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
    v-if="panel"
    :key="panel.key"
    :window-key="panel.key"
  />
  <Modal
    :open="settings"
    title="菜单栏与快捷键"
    @close="settings = false"
  >
    <div class="quick-settings">
      <nav aria-label="快捷中心设置">
        <button
          v-for="name in tabs"
          :key="name"
          :aria-pressed="tab === name"
          @click="tab = name"
        >{{ name }}</button>
      </nav>
      <template v-if="tab === '通用'">
        <label><FormControl v-model="prefs.enabled" type="checkbox" /> 显示方舟菜单栏图标</label>
        <p>隐藏图标后，仍可通过方舟菜单打开设置，应用和操作的全局快捷键继续生效。</p>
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
        v-for="row in tab === '通用' ? [] : rows"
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
        <button
          v-else
          class="record"
          :class="{ listening: recording === row.id }"
          :disabled="row.id === 'menu' && !prefs.enabled"
          @click="recording = row.id"
        >{{ recording === row.id ? '请按组合键' : failures.includes(row.id) ? '已冲突，重录' : formatKey(prefs.keys[row.id]) || '录入' }}</button>
        <button
          v-if="tab === '全局快捷键' && prefs.keys[row.id]"
          :aria-label="'清除 ' + row.title"
          @click="bind(row.id, '')"
        >×</button>
      </div>
    </div>
  </Modal>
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
.quick-settings nav {
  display: flex;
  gap: 4px;
  margin-bottom: 12px;
  padding: 4px;
  border-radius: 10px;
  background: #8881;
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
.quick-row [aria-pressed='true'] {
  color: #cf8912;
}
</style>
