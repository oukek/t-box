<script setup lang="ts">
import { deviceCapabilityLabels } from '@t-box/app-contracts'
import { Modal } from '@t-box/ui-kit'
import { deviceConsent } from './consent'
</script>

<template>
  <Modal
    :open="!!deviceConsent.current"
    :title="deviceConsent.current?.title ?? '应用设备权限'"
    @close="deviceConsent.current?.resolve(false)"
  >
    <template v-if="deviceConsent.current">
      <p v-if="deviceConsent.current.description">{{ deviceConsent.current.description }}</p>
      <p v-else>允许“{{ deviceConsent.current.appName }}”使用以下本机能力？</p>
      <dl v-if="deviceConsent.current.fields" class="write-fields">
        <template v-for="(field, index) in deviceConsent.current.fields" :key="index">
          <dt>{{ field.label }}</dt>
          <dd>{{ field.value }}</dd>
        </template>
      </dl>
      <pre
        v-if="deviceConsent.current.details"
        class="action-arguments"
        tabindex="0"
        aria-label="发送给接收应用的参数"
      >{{ deviceConsent.current.details }}</pre>
      <ul v-if="deviceConsent.current.capabilities.length"><li v-for="item in deviceConsent.current.capabilities" :key="item">{{ deviceCapabilityLabels[item] }}</li></ul>
      <p v-if="!deviceConsent.current.description" class="muted">系统权限会在使用时单独询问；可在设置中撤销应用授权。</p>
      <div class="dialog-actions"><button class="button button-secondary" @click="deviceConsent.current?.resolve(false)">不允许</button><button class="button" @click="deviceConsent.current?.resolve(true)">{{ deviceConsent.current.fields ? '允许并执行' : '允许' }}</button></div>
    </template>
  </Modal>
</template>

<style scoped>
.write-fields {
  display: grid;
  grid-template-columns: minmax(4em, 25%) 1fr;
  gap: 10px;
  padding: 14px;
  border-radius: 12px;
  background: var(--surface, #f4f6f8);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.write-fields dt {
  opacity: 0.72;
}
.write-fields dd {
  margin: 0;
}
.action-arguments {
  max-block-size: min(14rem, 35dvh);
  padding: 0.75rem;
  overflow: auto;
  background: var(--surface, #f4f6f8);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
