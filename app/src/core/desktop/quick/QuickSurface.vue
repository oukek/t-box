<script setup lang="ts">
import { computed, provide } from 'vue'
import ApplicationSurface from '../../app-runtime/ApplicationSurface.vue'
import { applicationWindowKey } from '../../app-runtime/windowContext'
import { panelFor, requestPanelClose } from './panel'

const props = defineProps<{ windowKey: string }>()
const panel = computed(() => panelFor(props.windowKey))
provide(applicationWindowKey, props.windowKey)
</script>

<template>
  <div
    v-if="panel"
    class="quick-surface"
    :class="{ fallback: panel.fallback }"
    :data-quick-panel="panel.title"
    :data-quick-command="`action:${panel.appId}:${panel.action}`"
    :data-token="panel.key"
    :data-panel-width="panel.document?.width"
    :data-panel-height="panel.document?.height"
    :data-panel-remember="panel.document?.remember"
  >
    <button
      v-if="panel.fallback"
      class="button"
      @click="requestPanelClose(panel.key)"
    >关闭快捷窗口</button>
    <ApplicationSurface
      :destination="panel"
      :open-revision="panel.revision"
      embedded
    />
  </div>
</template>

<style scoped>
.quick-surface {
  position: fixed;
  top: 0;
  left: -200vw;
  width: 460px;
  height: 620px;
  display: flex;
  flex-direction: column;
}
.quick-surface.fallback {
  inset: 6% 0;
  margin: auto;
  max-width: 94vw;
  max-height: 88vh;
  z-index: 5000;
  background: var(--surface, white);
  box-shadow: 0 14px 80px #0004;
  border-radius: 16px;
  overflow: hidden;
}
</style>
