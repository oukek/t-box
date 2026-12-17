<script setup lang="ts">
import type { AppClient } from '@t-box/app-sdk'
import type {
  Content,
  Note,
  Passage,
  Saved,
  Story,
} from '@t-box/moments-contracts'
import { MomentsError } from '@t-box/moments-contracts'
import { AppIcon, Modal } from '@t-box/ui-kit'
import DateSheetField from '@t-box/ui-kit/DateSheetField.vue'
import Disclosure from '@t-box/ui-kit/Disclosure.vue'
import FileTrigger from '@t-box/ui-kit/FileTrigger.vue'
import FormControl from '@t-box/ui-kit/FormControl.vue'
import { computed, ref, watch } from 'vue'

const props = defineProps<{ client: AppClient, mode: 'note' | 'story' | 'later', value: Content, locked: boolean, choices: { row: Saved, label: string }[], busy: boolean, revision: number, error: string }>()
const emit = defineEmits<{
  discard: []
  draft: [Note, boolean, string]
  close: []
  save: [Content, boolean, string]
}>()
const draft = ref<Content>(JSON.parse(JSON.stringify(props.value)))
const today = () =>
  new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10)
const next = ref<Passage>({ date: today(), text: '', photos: [] })
const passage = computed(() =>
  props.mode === 'later' ? next.value : (draft.value as Note).first,
)
const story = computed(() => draft.value as Story)
const note = computed(() => draft.value as Note)
const lock = ref(props.locked)
const pass = ref('')
const again = ref('')
const message = ref('')
const photosBusy = ref(false)
const picker = ref<InstanceType<typeof FileTrigger>>()
watch(
  [draft, lock, pass, again],
  () => {
    if (props.mode === 'note' && props.revision === 0) {
      emit(
        'draft',
        note.value,
        lock.value,
        pass.value.length >= 8 && pass.value === again.value ? pass.value : '',
      )
    }
  },
  { deep: true, flush: 'sync' },
)
async function photos(files: File[]) {
  photosBusy.value = true
  message.value = ''
  try {
    if (files.length + passage.value.photos.length > 6) {
      throw MomentsError.MOMENTS_INVALID('每次最多放 6 张照片')
    }
    const urls = []
    for (const f of files) {
      urls.push(await props.client.images.dataUrl(f, { maxWidth: 960, maxHeight: 960, quality: 0.74 }))
    }
    passage.value.photos.push(...urls)
  } catch (e) {
    message.value = e instanceof Error ? e.message : '图片无法读取'
  } finally {
    photosBusy.value = false
  }
}
function submit() {
  message.value = ''
  if (
    lock.value &&
    !props.locked &&
    (pass.value.length < 8 || pass.value !== again.value)
  ) {
    message.value = '请输入至少 8 位口令，两次输入须一致'
    return
  }
  if (props.mode === 'story' && !story.value.title.trim()) {
    message.value = '给故事取个名字'
    return
  }
  if (
    props.mode !== 'story' &&
    !passage.value.text.trim() &&
    !passage.value.photos.length
  ) {
    message.value = '写点文字或放一张照片'
    return
  }
  const content =
    props.mode === 'later'
      ? { ...note.value, later: [...note.value.later, next.value] }
      : draft.value
  emit('save', content, lock.value, pass.value)
}
function select(id: string, checked: boolean) {
  story.value.entries = checked
    ? [...story.value.entries, id]
    : story.value.entries.filter((x) => x !== id)
}
</script>

<template>
  <Modal
    open
    :title="
      mode === 'later' ? '补个后来' : mode === 'story' ? (revision ? '整理故事' : '创建故事') : (revision ? '编辑片段' : '记一笔')
    "
    :busy="busy || photosBusy"
    class="moment-editor"
    @close="emit('close')"
  >
    <div class="edit-body">
      <template v-if="mode === 'story'">
        <label>
          故事名
          <FormControl
            v-model="story.title"
            maxlength="100"
            placeholder="例如，和外婆学做菜"
          />
        </label>
        <div class="story-picker">
          <fieldset>
            <legend>选择片段</legend>
            <p v-if="!choices.length">先记下一个生活片段，再把它收入故事。</p>
            <label
              v-for="choice in choices"
              :key="choice.row.item.id"
              class="option"
            >
              <FormControl
                type="checkbox"
                :model-value="story.entries.includes(choice.row.item.id)"
                @update:model-value="select(choice.row.item.id, $event)"
              />
              {{ choice.label }}
            </label>
          </fieldset>
          <aside class="chosen">
            <small>已选片段 · {{ story.entries.length }}</small>
            <p v-if="!story.entries.length">选中的片段会在这里按日期排列。</p>
            <ul v-else>
              <li v-for="choice in choices.filter((item) => story.entries.includes(item.row.item.id)).slice().reverse()" :key="choice.row.item.id">
                {{ choice.label }}
              </li>
            </ul>
          </aside>
        </div>
      </template>
      <template v-else>
        <aside v-if="mode === 'later'" class="original">
          <small>原片段 · {{ note.first.date }}</small>
          <p>{{ note.first.text || '照片片段' }}</p>
          <img
            v-if="note.first.photos[0]"
            :src="note.first.photos[0]"
            alt="原片段照片"
          >
        </aside>
        <section class="writing-page" aria-label="书写区">
          <DateSheetField v-model="passage.date" label="记录日期" />
          <FormControl
            v-model="passage.text"
            multiline
            rows="5"
            maxlength="12000"
            :aria-label="mode === 'later' ? '后来发生了什么' : '片段正文'"
            :placeholder="mode === 'later' ? '后来发生了什么？' : '想记住什么？'"
          />
          <div class="thumbnails">
            <figure v-for="(src, i) in passage.photos" :key="i">
              <img :src="src" alt="待保存照片">
              <button
                :aria-label="'移除第' + (i + 1) + '张照片'"
                @click="passage.photos.splice(i, 1)"
              >
                ×
              </button>
            </figure>
          </div>
          <FileTrigger
            ref="picker"
            :sources="['photos', 'camera', 'files']"
            :select="client.files.selectLocal"
            accept="image/*"
            multiple
            @error="message = $event"
            @files="photos"
          />
          <button
            class="photo-tool"
            :disabled="photosBusy"
            @click="picker?.click()"
          >
            <AppIcon name="image" :size="16" />{{ photosBusy ? '处理照片…' : '添加照片' }}
          </button>
        </section>
        <Disclosure v-if="mode === 'note'">
          <template #summary>人物和地点</template>
          <label>
            人物
            <FormControl v-model="note.person" maxlength="80" />
          </label>
          <label>
            地点
            <FormControl v-model="note.place" maxlength="80" />
          </label>
        </Disclosure>
      </template>
      <label v-if="mode !== 'later'" class="option">
        <FormControl v-model="lock" type="checkbox" />
        {{ mode === 'story' ? '加密这个故事' : '加密这一笔' }}
      </label>
      <template v-if="lock && !locked">
        <p>
          请记住口令，遗失后无法找回。{{
            mode === 'story'
              ? '故事名和编排会加密，原片段可单独设锁。'
              : '正文、照片和后来一起加密。'
          }}
        </p>
        <label>
          加密口令
          <FormControl
            v-model="pass"
            type="password"
            autocomplete="new-password"
          />
        </label>
        <label>
          确认口令
          <FormControl
            v-model="again"
            type="password"
            autocomplete="new-password"
          />
        </label>
      </template>
      <p v-if="message || error" role="alert">{{ message || error }}</p>
    </div>
    <p v-if="mode === 'note' && !revision" class="draft-hint">
      {{
        lock
          ? '确认口令后，加密草稿暂存在当前标签页。'
          : '草稿暂存在当前标签页，保存后同步到账户。'
      }}
    </p>
    <template #footer>
      <button
        v-if="mode === 'note' && !revision"
        :disabled="busy || photosBusy"
        @click="emit('discard')"
      >
        丢弃草稿
      </button>
      <button :disabled="busy || photosBusy" @click="emit('close')">
        {{ mode === 'note' && !revision ? '关闭' : '取消' }}
      </button>
      <button
        class="primary"
        :disabled="busy || photosBusy"
        @click="submit"
      >
        {{ busy ? '正在保存…' : mode === 'later' ? '保存后来' : '保存' }}
      </button>
    </template>
  </Modal>
</template>
