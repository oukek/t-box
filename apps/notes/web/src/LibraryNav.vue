<script setup lang="ts">
import type { Folder } from '@t-box/notes-contracts'
import { AppIcon } from '@t-box/ui-kit'

defineProps<{ folders: Folder[], folder: string, count: (id: string) => number, unavailable: boolean }>()
const emit = defineEmits<{ select: [id: string], create: [] }>()
</script>

<template>
  <nav aria-label="备忘录文件夹">
    <div class="group-label">资料库</div>
    <button
      v-for="(label, id) in { all: '全部备忘录', trash: '最近删除' }"
      :key="id"
      class="directory"
      :class="{ selected: folder === id }"
      @click="emit('select', id)"
    ><AppIcon :name="id === 'all' ? 'file' : 'trash'" :size="16" />{{ label }}<small>{{ count(id) }}</small></button>
    <div class="group-label between">我的文件夹<button
      aria-label="新建文件夹"
      :disabled="unavailable"
      @click="emit('create')"
    ><AppIcon name="plus" :size="15" /></button></div>
    <button
      v-for="f in folders"
      :key="f.id"
      class="directory"
      :class="{ selected: folder === f.id }"
      @click="emit('select', f.id)"
    ><AppIcon name="folder" :size="16" />{{ f.title }}<small>{{ count(f.id) }}</small></button>
  </nav>
</template>
