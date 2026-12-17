<script setup lang="ts">
import { AppIcon, Modal, SheetSelect } from '@t-box/ui-kit'
import ApplicationHeader from '@t-box/ui-kit/ApplicationHeader.vue'
import FileTrigger from '@t-box/ui-kit/FileTrigger.vue'
import FormControl from '@t-box/ui-kit/FormControl.vue'
import { ref } from 'vue'
import ImageViewer from '../../components/ImageViewer.vue'
import ResourceImage from '../../components/ResourceImage.vue'
import { selectHostFiles } from '../../core/app-runtime/fileSelection'
import { backFromApplication } from '../../core/navigation'
import { isNativeIos } from '../../core/platform'
import { fileSize } from './resourcesApi'
import { titles, useLibrary, views } from './useLibrary'

const fileInput = ref<InstanceType<typeof FileTrigger>>()
const { view, parent, crumbs, source, panel, selected, rows, folders, image, quota, name, target, busy, error, close, show, navigate, refresh, open, deliver, update, upload } = useLibrary()
const generatedLabel = isNativeIos() ? '生成的文件' : 'AI 生成'
const filters = [{ value: '', label: '全部来源' }, { value: 'uploaded', label: '我上传的' }, { value: 'generated', label: generatedLabel }]
</script>

<template>
  <section class="resources-page">
    <ApplicationHeader
      title="我的文件"
      back-label=""
      @back="backFromApplication"
    >
      <template #actions>
        <button
          v-if="view === 'files'"
          class="button button-secondary resource-upload"
          :disabled="busy"
          @click="show('mkdir')"
        >新建目录</button>
        <button
          v-if="view === 'files'"
          class="button button-primary resource-upload"
          :disabled="busy"
          @click="fileInput?.click()"
        >
          <AppIcon name="arrowUp" :size="16" />上传
        </button>
      </template>
    </ApplicationHeader>
    <FileTrigger
      ref="fileInput"
      :sources="['photos', 'camera', 'files']"
      :select="selectHostFiles"
      accept="image/png,image/jpeg,image/webp,.pdf,.txt,.md"
      multiple
      aria-label="上传文件"
      @error="error = $event"
      @files="upload"
    />
    <nav class="resources-filter" aria-label="文件视图">
      <button
        v-for="(label, id) in views"
        :key="id"
        :class="{ active: view === id }"
        :aria-pressed="view === id"
        :disabled="busy"
        @click="navigate(id)"
      >{{ label }}</button>
    </nav>
    <div class="drive-tools">
      <div v-if="view === 'files'" class="drive-path">
        <button :disabled="busy" @click="navigate('files')">根目录</button>
        <template v-for="item in crumbs" :key="item.id">
          <span>/</span><button :disabled="busy" @click="navigate('files', item.id)">{{ item.name }}</button>
        </template>
      </div>
      <span v-else-if="view === 'trash'">仍占用空间，原附件引用继续有效。</span>
      <span v-else>{{ rows.length }} 项</span>
      <SheetSelect
        v-if="view === 'files' && !parent"
        v-model="source"
        :options="filters"
        label="文件来源"
      />
      <button
        class="button button-secondary resource-upload"
        :disabled="busy"
        @click="refresh"
      >刷新</button>
    </div>
    <p v-if="quota" class="muted">{{ fileSize(quota.bytes) }} / {{ fileSize(quota.maxBytes) }} · {{ quota.files }} / {{ quota.maxFiles }} 个文件</p>
    <p
      v-if="error && !panel"
      class="form-error"
      role="alert"
    >{{ error }}</p>
    <div v-if="!rows.length" class="resource-empty">
      <AppIcon :name="view === 'trash' ? 'trash' : 'folder'" :size="38" />
      <h2>{{ busy ? '正在读取…' : error ? '请刷新重试' : '这里还没有内容' }}</h2>
      <p v-if="view === 'files' && !busy">支持 PNG、JPEG、WebP、PDF（不超过 10 MB）和文本（不超过 2 MB）。</p>
    </div>
    <article
      v-for="item in rows"
      :key="item.id"
      class="drive-row"
    >
      <button
        class="drive-entry"
        :disabled="busy || item.trashed"
        @click="open(item)"
      >
        <ResourceImage v-if="item.file?.mimeType.startsWith('image/') && !item.trashed" :resource="item.file" />
        <AppIcon
          v-else
          :name="item.file ? 'file' : 'folder'"
          :size="25"
        />
        <span>{{ item.name }}<small>{{ item.file ? fileSize(item.file.size) + ' · ' + (item.file.source === 'generated' ? generatedLabel : '我上传的') : '目录' }}</small></span>
      </button>
      <template v-if="item.trashed">
        <button
          class="drive-action"
          :disabled="busy"
          @click="update('restore', item)"
        >恢复</button>
        <button
          class="drive-action danger"
          :disabled="busy"
          @click="show('delete', item)"
        >永久删除</button>
      </template>
      <template v-else>
        <button
          class="drive-action"
          :disabled="busy"
          :aria-pressed="item.favorite"
          @click="update('favorite', item)"
        >{{ item.favorite ? '已收藏' : '收藏' }}</button>
        <button
          class="drive-action"
          :disabled="busy"
          :aria-label="'管理 ' + item.name"
          @click="show('detail', item)"
        >更多</button>
      </template>
    </article>
    <Modal
      :open="!!panel"
      :title="(panel === 'detail' ? selected?.name : panel && titles[panel]) || '我的文件'"
      @close="!busy && close()"
    >
      <template v-if="panel === 'detail' && selected">
        <button
          v-if="selected.file?.mimeType.startsWith('image/')"
          class="resource-detail-image"
          aria-label="查看大图"
          @click="image = selected.file"
        >
          <ResourceImage :resource="selected.file" />
        </button>
        <div class="drive-options">
          <template v-if="selected.file">
            <button
              class="button button-primary"
              :disabled="busy"
              @click="deliver(selected.file, 'open')"
            >打开方式</button>
            <button
              class="button button-secondary"
              :disabled="busy"
              @click="deliver(selected.file, 'save')"
            >下载文件</button>
          </template>
          <button
            class="button button-secondary"
            :disabled="busy"
            @click="show('move', selected)"
          >移动到</button>
          <button
            class="button button-secondary"
            :disabled="busy"
            @click="show('copy', selected)"
          >复制到</button>
          <button
            class="button button-secondary"
            :disabled="busy"
            @click="update('trash')"
          >移入回收站</button>
        </div>
      </template>
      <template v-else-if="panel && panel !== 'detail'">
        <FormControl
          v-if="panel === 'mkdir'"
          v-model="name"
          aria-label="目录名称"
          placeholder="目录名称"
          maxlength="100"
          @keydown.enter="!$event.isComposing && name.trim() && update('mkdir')"
        />
        <p v-else-if="panel === 'delete'">永久删除「{{ selected?.name }}」{{ selected?.file ? '' : '及目录下的所有内容' }}？此操作无法撤销，关联附件将无法访问。</p>
        <SheetSelect
          v-else
          v-model="target"
          :options="folders"
          label="目标目录"
        />
        <footer class="dialog-footer">
          <button
            class="button button-secondary"
            :disabled="busy"
            @click="close"
          >取消</button>
          <button
            class="button button-primary"
            :disabled="busy || (panel === 'mkdir' && !name.trim())"
            @click="update(panel)"
          >{{ panel === 'delete' ? '永久删除' : '确定' }}</button>
        </footer>
      </template>
      <p
        v-if="error"
        role="alert"
        class="form-error"
      >{{ error }}</p>
    </Modal>
    <ImageViewer :resource="image" @close="image = null" />
  </section>
</template>

<style scoped>
.drive-tools,
.drive-path,
.drive-row,
.drive-entry {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  font-size: 13px;
  color: var(--muted);
}
.drive-tools > :first-child,
.drive-entry {
  flex: 1;
}
.drive-tools :deep(.sheet-select-trigger) {
  width: auto;
  max-width: 44%;
}
.drive-tools > .button {
  flex: none;
}
.drive-path {
  flex-wrap: wrap;
}
.drive-entry,
.drive-action,
.drive-path button {
  padding: 6px 0;
  min-height: 38px;
  border: none;
  background: transparent;
  color: inherit;
  overflow-wrap: anywhere;
}
.drive-row {
  border-bottom: 1px solid #849c9829;
  padding: 6px 0;
}
.drive-entry {
  gap: 12px;
  text-align: left;
  color: var(--ink);
  font-weight: 500;
}
.drive-entry :deep(img),
.drive-entry :deep(svg) {
  width: 34px;
  height: 34px;
  flex: none;
  object-fit: cover;
  border-radius: 7px;
  color: var(--accent);
}
.drive-entry small {
  display: block;
  font-weight: 400;
  font-size: 11px;
  color: var(--muted);
  margin-top: 4px;
}
.drive-action {
  padding-inline: 6px;
  white-space: nowrap;
  font-size: 12px;
}
.drive-action[aria-pressed='true'],
.drive-path button,
.drive-action:hover {
  color: var(--accent);
}
.danger {
  color: #b74038;
}
.drive-options {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  margin-top: 12px;
}
.resources-filter {
  flex-wrap: wrap;
  padding-bottom: 8px;
}
</style>
