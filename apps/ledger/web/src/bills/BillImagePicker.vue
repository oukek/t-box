<script setup lang="ts">
import { AppIcon } from '@t-box/ui-kit'
import FileTrigger from '@t-box/ui-kit/FileTrigger.vue'
import { application } from '../runtime'

defineProps<{ disabled?: boolean }>()
defineEmits<{ select: [file: File], error: [] }>()
</script>

<template>
  <FileTrigger
    :select="application.client.files.selectLocal"
    :sources="['camera', 'photos']"
    accept="image/*"
    :disabled="disabled"
    class="button button-secondary"
    @files="files => files[0] && $emit('select', files[0])"
    @error="$emit('error')"
  >
    <AppIcon name="image" :size="17" /><slot />
  </FileTrigger>
</template>
