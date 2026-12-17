<script setup lang="ts">
import { provideDialogRequests } from '../runtime/dialogRequests'
import DialogRequestView from './DialogRequestView.vue'

const props = defineProps<{ scope: 'system' | 'window' }>()
const { requests, cancelAll } = provideDialogRequests(props.scope)
defineExpose({ cancelAll })
</script>

<template>
  <slot />
  <DialogRequestView
    v-for="request in requests"
    :key="request.state.uuid"
    :request="request"
  />
</template>
