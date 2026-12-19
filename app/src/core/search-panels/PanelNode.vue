<script setup lang="ts">
import type { SearchPanelAction, SearchPanelNode } from '@t-box/app-contracts'
import { AppIcon } from '@t-box/ui-kit'
import FormControl from '@t-box/ui-kit/FormControl.vue'

const props = defineProps<{
  node: SearchPanelNode
  actions?: SearchPanelAction[]
  fields: Record<string, string>
  busy: boolean
}>()
const emit = defineEmits<{ action: [id: string], field: [id: string, value: string] }>()
function actionIcon(id: string) {
  return props.actions?.some((item) => item.id === id && item.type === 'copy') ? 'copy' : 'right'
}
</script>

<template>
  <div
    v-if="'children' in node"
    class="panel-layout"
    :class="'panel-' + node.kind"
  >
    <PanelNode
      v-for="(child, index) in node.children"
      :key="index"
      :node="child"
      :actions="actions"
      :fields="fields"
      :busy="busy"
      @action="emit('action', $event)"
      @field="(id, value) => emit('field', id, value)"
    />
  </div>
  <p v-else-if="node.kind === 'text'" :class="'panel-text ' + (node.style ?? 'body')">{{ node.text }}</p>
  <label v-else-if="node.kind === 'field'" class="panel-field">
    <span>{{ node.text }}</span>
    <FormControl
      :model-value="fields[node.id]"
      :maxlength="2048"
      @update:model-value="emit('field', node.id, $event)"
    />
  </label>
  <button
    v-else-if="node.kind === 'button'"
    type="button"
    class="panel-button"
    :disabled="busy"
    @click="emit('action', node.action)"
  >{{ node.text }}</button>
  <component
    :is="node.action ? 'button' : 'div'"
    v-else
    :type="node.action ? 'button' : undefined"
    :disabled="node.action && busy || undefined"
    :class="'panel-' + node.kind"
    @click="node.action && emit('action', node.action)"
  >
    <span>{{ node.text }}</span>
    <strong>{{ node.value }}</strong>
    <AppIcon
      v-if="node.action"
      :name="actionIcon(node.action)"
      :size="node.kind === 'result' ? 18 : 13"
    />
  </component>
</template>

<style scoped>
.panel-layout {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  color: var(--ink, #1e3934);
  font-size: 14px;
}
.panel-row,
.panel-split {
  flex-direction: row;
  flex-wrap: wrap;
  gap: 7px;
}
.panel-split > * {
  flex: 1 1 140px;
}
.panel-card,
.panel-result {
  border: 1px solid color-mix(in srgb, var(--accent, #22826e) 18%, transparent);
  background: color-mix(in srgb, var(--accent, #22826e) 7%, transparent);
  border-radius: 14px;
  padding: 15px;
}
.panel-result,
.panel-item {
  min-width: 0;
  width: 100%;
  display: grid;
  align-items: center;
  gap: 5px 12px;
  color: inherit;
  text-align: left;
  font: inherit;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.panel-result {
  grid-template-columns: minmax(0, 1fr) auto;
}
.panel-result span {
  grid-column: 1;
  color: var(--muted, #536d68);
}
.panel-result strong {
  grid-column: 1;
  font-size: clamp(26px, 5vw, 36px);
  line-height: 1.2;
  font-weight: 580;
  letter-spacing: -0.03em;
  color: var(--accent, #166556);
}
.panel-result :deep(svg) {
  grid-row: 1 / 3;
  grid-column: 2;
}
.panel-list {
  gap: 0;
}
.panel-item {
  grid-template-columns: minmax(0, 1fr) minmax(0, max-content) auto;
  border: 0;
  background: transparent;
  padding: 9px 7px;
  border-radius: 7px;
}
.panel-item span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.panel-item strong {
  text-align: end;
}
.panel-text {
  margin: 0;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.panel-text.caption {
  color: var(--muted, #526678);
  font-size: 12px;
  margin-top: 4px;
}
.panel-text.title {
  font-weight: 600;
  font-size: 19px;
}
.panel-text.accent {
  color: var(--accent, #166556);
}
.panel-field {
  display: grid;
  gap: 5px;
}
.panel-button {
  font: inherit;
  font-size: 13px;
  color: inherit;
  background: var(--surface-muted, #f1f5f4);
  border-radius: 8px;
  border: 1px solid transparent;
  padding: 7px 10px;
}
.panel-layout button {
  cursor: pointer;
}
.panel-layout button:is(:hover, :focus-visible) {
  background: color-mix(in srgb, var(--accent, #22826e) 12%, transparent);
}
.panel-layout button:focus-visible {
  outline: 2px solid var(--accent, #22826e);
  outline-offset: 1px;
}
</style>
