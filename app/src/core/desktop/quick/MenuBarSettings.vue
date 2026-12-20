<script setup lang="ts">
import type { menuBarCatalog, MenuBarPreferences } from './menuBar'
import { SheetSelect } from '@t-box/ui-kit'
import FormControl from '@t-box/ui-kit/FormControl.vue'
import { computed, shallowRef, watch } from 'vue'
import { maximumTitles, menuPreferences, readMenuBar, resolveMenuBar } from './menuBar'

const props = defineProps<{ catalog: ReturnType<typeof menuBarCatalog> }>()
const model = defineModel<MenuBarPreferences>()
const saved = computed(() => menuPreferences(props.catalog, model.value))
const limit = computed(() => props.catalog.panels.some((p) => p.appId.startsWith('@')) ? maximumTitles : 3)
const resolved = computed(() => resolveMenuBar(props.catalog, saved.value))
const inactive = computed(() => saved.value.titles.filter((key) => !resolved.value.titles.some((title) => title.key === key)))
const now = shallowRef(new Date())
const weekday = new Intl.DateTimeFormat('zh-CN', { weekday: 'short' })
watch(() => resolved.value.titles.map((item) => item.format ?? '').join(' '), (formats, _, cleanup) => {
  if (!formats.trim()) {
    return
  }
  const cadence = formats.includes('ss') ? 1000 : 60000
  let timer: ReturnType<typeof setTimeout>
  function tick() {
    now.value = new Date()
    timer = setTimeout(tick, cadence - Date.now() % cadence)
  }
  tick()
  cleanup(() => clearTimeout(timer))
}, { immediate: true })
const options = computed(() => [
  { value: 'auto', label: '跟随展示内容' },
  { value: 'off', label: '仅快捷列表' },
  ...props.catalog.panels.map(({ appId, name }) => ({ value: 'app:' + appId, label: name })),
])
function update(value: Partial<MenuBarPreferences>) {
  model.value = readMenuBar({ ...saved.value, ...value })
}
function toggle(key: string) {
  const list = saved.value.titles
  update({ titles: list.includes(key) ? list.filter((id) => id !== key) : [...list, key] })
}
const examples = computed(() => {
  const date = now.value
  const two = (v: number) => String(v).padStart(2, '0')
  const tokens: Record<string, string> = {
    yyyy: String(date.getFullYear()),
    MM: two(date.getMonth() + 1),
    M: String(date.getMonth() + 1),
    dd: two(date.getDate()),
    d: String(date.getDate()),
    EEE: weekday.format(date),
    HH: two(date.getHours()),
    mm: two(date.getMinutes()),
    ss: two(date.getSeconds()),
  }
  return resolved.value.titles.map((item) => {
    const text = 'metric' in item
      ? item.example
      : item.text ?? item.format?.replace(/yyyy|MM?|dd?|EEE|HH|mm|ss/g, (token) => tokens[token]!)
    return { key: item.key, text, stacked: text?.includes('\n') }
  })
})
</script>

<template>
  <div class="menu-display">
    <div class="sample" aria-label="菜单栏样式示例">
      <svg
        v-if="resolved.icon"
        width="18"
        height="18"
        viewBox="0 0 20 20"
        fill="currentColor"
        aria-label="方舟图标"
      >
        <path d="M8 1h4v2h4v5l-6-2-6 2V3h4zm-2 4v1l4-1 4 1V5zM2 10l8-3 8 3-2.5 5a5 5 0 0 1-5.5-1 5 5 0 0 1-5.5 1zM1 17a6 6 0 0 0 9-1 6 6 0 0 0 9 1v2a8 8 0 0 1-9-1 8 8 0 0 1-9 1z" />
      </svg>
      <span
        v-for="example in examples"
        :key="example.key"
        :class="{ stacked: example.stacked }"
      >{{ example.text }}</span>
    </div>
    <label>
      <FormControl
        type="checkbox"
        :model-value="saved.icon"
        @update:model-value="update({ icon: !!$event })"
      />
      同时显示方舟图标<span v-if="!resolved.titles.length && !saved.icon">（没有可用文字时保留）</span>
    </label>
    <div class="section-heading">
      <strong>菜单栏文字</strong>
      <button class="reset" @click="model = undefined">恢复默认样式</button>
    </div>
    <div v-if="inactive.length" class="section-heading">
      <span>{{ inactive.length }} 项暂不可用，已保留选择。</span>
      <button class="reset" @click="update({ titles: resolved.titles.map((item) => item.key) })">移除不可用项</button>
    </div>
    <p>上方为样式示例。按勾选顺序显示，最多 {{ limit }} 项。菜单栏空间有限，建议选择常用的两三项。</p>
    <div class="choices">
      <label v-for="title in catalog.titles" :key="title.key">
        <FormControl
          type="checkbox"
          :model-value="saved.titles.includes(title.key)"
          :disabled="saved.titles.length >= limit && !saved.titles.includes(title.key)"
          @update:model-value="toggle(title.key)"
        />
        {{ title.name }} · {{ title.label }}
      </label>
    </div>
    <p v-if="!catalog.titles.length">应用注册展示内容后可在这里选择。</p>
    <strong>点击后显示的面板</strong>
    <SheetSelect
      label="选择应用面板"
      placeholder="该应用暂不可用"
      :model-value="saved.panel"
      :options="options"
      desktop-modal
      @update:model-value="update({ panel: $event })"
    />
    <p>右侧可切换应用面板。选“仅快捷列表”可收起右侧区域。</p>
  </div>
</template>

<style scoped>
.menu-display {
  display: grid;
  gap: 10px;
  padding: 4px;
}
.section-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.section-heading span,
.reset {
  font-size: 13px;
}
.reset {
  padding: 4px 0;
  border: none;
  color: var(--accent, #14736a);
  background: transparent;
}
.reset:hover {
  text-decoration: underline;
}
.sample {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  padding: 6px;
  border-radius: 12px;
  color: white;
  background: linear-gradient(105deg, #2d515a, #426578);
  font-variant-numeric: tabular-nums;
}
.sample span {
  font-size: 14px;
  font-weight: 500;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.sample .stacked {
  flex: none;
  font-size: 10px;
  font-weight: 600;
  line-height: 11px;
  white-space: pre;
}
.choices {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 10px;
  margin-bottom: 6px;
}
.menu-display label {
  display: flex;
  gap: 6px;
  align-items: center;
  font-size: 13px;
}
.choices label:has(:disabled) {
  opacity: 0.55;
}
.menu-display p {
  font-size: 13px;
  color: var(--muted);
  margin: 0;
  line-height: 1.5;
}
</style>
