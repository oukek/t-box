<script setup lang="ts">
import type { AppWindow } from '../windows/windowWorkspace'
import { AppIcon, Modal } from '@t-box/ui-kit'
import FormControl from '@t-box/ui-kit/FormControl.vue'
import { computed, ref } from 'vue'
import { getApplication } from '../../applications'
import { dockStatus } from '../../dock/status'
import DockIcon from './DockIcon.vue'

const props = defineProps<{
  windows: AppWindow[]
  spaces: number[]
  current: number
  activeKey?: string
}>()
const emit = defineEmits<{
  dismiss: []
  resume: [item: AppWindow]
  select: [space: number]
  create: [item?: AppWindow]
  move: [item: AppWindow, target: number]
  remove: [space: number]
}>()
const query = ref('')
const movingId = ref<number>()
const moving = computed(() => props.windows.find((item) => item.id === movingId.value))
const title = (item: AppWindow) => item.title || getApplication(item.appId)?.name || item.appId
const groups = computed(() => {
  const search = query.value.trim().toLocaleLowerCase()
  const rows = [...props.windows].sort((a, b) => b.order - a.order)
  return props.spaces.map((id) => {
    const items = rows.filter((item) => item.space === id)
    return {
      id,
      count: items.length,
      matches: items.filter((item) => [title(item), getApplication(item.appId)?.name, item.appId].some((value) => value?.toLocaleLowerCase().includes(search))),
    }
  }).filter((group) => moving.value || !search || group.matches.length)
})
function choose(space: number) {
  if (moving.value) {
    emit('move', moving.value, space)
    movingId.value = undefined
  } else {
    emit('select', space)
    emit('dismiss')
  }
}
function create() {
  emit('create', moving.value)
  query.value = ''
  movingId.value = undefined
}
</script>

<template>
  <Modal
    open
    :title="moving ? '移动窗口' : '窗口总览'"
    @close="emit('dismiss')"
  >
    <div class="overview">
      <p v-if="moving">将「{{ title(moving) }}」移至</p>
      <FormControl
        v-else
        v-model="query"
        type="search"
        aria-label="查找窗口"
        placeholder="搜索应用或窗口名称"
      />
      <p v-if="!groups.length" role="status">没有匹配的窗口</p>
      <section
        v-for="group in groups"
        :key="group.id"
        :class="{ current: current === group.id }"
      >
        <header>
          <button
            class="space"
            :disabled="moving?.space === group.id"
            :aria-label="(moving ? '移动到' : '切换到') + '工作区 ' + group.id"
            @click="choose(group.id)"
          >
            <strong>工作区 {{ group.id }}</strong>
            <small>{{ group.count }} 个窗口</small>
            <small v-if="moving?.space === group.id">所在位置</small>
            <small v-else-if="current === group.id">当前</small>
            <AppIcon
              v-if="moving?.space !== group.id"
              name="right"
              :size="15"
            />
          </button>
          <button
            v-if="!moving && !group.count && spaces.length > 1"
            class="remove"
            :aria-label="'移除空工作区 ' + group.id"
            @click="emit('remove', group.id)"
          >移除</button>
        </header>
        <template v-if="!moving">
          <div
            v-for="item in group.matches"
            :key="item.id"
            class="row"
          >
            <button
              class="resume"
              :aria-label="'切换到' + title(item)"
              @click="emit('resume', item), emit('dismiss')"
            >
              <DockIcon :app="getApplication(item.appId)" :status="dockStatus([item])" />
              <span>{{ title(item) }}<small v-if="item.title">{{ getApplication(item.appId)?.name }}</small></span>
              <small v-if="item.display === 'minimized'">已最小化</small>
              <small v-else-if="item.key === activeKey">前台</small>
            </button>
            <button
              class="move"
              :aria-label="'移动' + title(item)"
              :disabled="item.closing"
              @click="movingId = item.id"
            >移动</button>
          </div>
        </template>
      </section>
    </div>
    <template #footer>
      <button
        v-if="moving"
        class="button button-secondary"
        @click="movingId = undefined"
      >返回总览</button>
      <button class="button button-primary" @click="create">{{ moving ? '移到新工作区' : '新建工作区' }}</button>
    </template>
  </Modal>
</template>

<style scoped>
.overview {
  display: grid;
  gap: 12px;
  font-size: 14px;
  --dock-icon-size: 30px;
}
section {
  border: 1px solid #dfe7e5;
  border-radius: 12px;
  overflow: hidden;
}
.current {
  border-color: #69ac9c;
}
header,
.row,
.resume,
.space {
  display: flex;
  align-items: center;
  gap: 8px;
}
header {
  background: #f3f6f8;
}
.current header {
  background: #e6f5ef;
  color: #126a59;
}
button {
  color: inherit;
  background: transparent;
  border: 0;
  font: inherit;
  min-height: 44px;
  cursor: pointer;
}
button:focus-visible {
  outline: 2px solid #126a59;
  outline-offset: -3px;
}
button:disabled {
  cursor: default;
  opacity: 0.65;
}
button:enabled:hover {
  background: #126a5910;
}
.space,
.resume {
  text-align: left;
  padding: 8px 12px;
  flex: 1;
  min-width: 0;
}
.space {
  flex-wrap: wrap;
}
.space strong,
.resume span {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
small {
  display: block;
  color: #526477;
  font-size: 12px;
}
.move,
.remove {
  font-size: 13px;
  padding-inline: 14px;
  color: #126a59;
}
.row + .row {
  border-top: 1px solid #edf1f4;
}
</style>
