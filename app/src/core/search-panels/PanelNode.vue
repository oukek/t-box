<script setup lang="ts">
import type { SearchPanelAction, SearchPanelNode } from '@t-box/app-contracts'
import { AppIcon } from '@t-box/ui-kit'
import FormControl from '@t-box/ui-kit/FormControl.vue'
import PanelClock from './PanelClock.vue'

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
    :style="node.kind === 'grid' ? { gridTemplateColumns: 'repeat(' + node.columns + ', minmax(0, 1fr))' } : undefined"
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
  <PanelClock v-else-if="node.kind === 'clock'" :node="node" />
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
    :class="[node.style, { 'panel-icon': node.icon }]"
    :aria-label="node.icon ? node.text : undefined"
    :title="node.icon ? node.text : undefined"
    :disabled="busy"
    @click="emit('action', node.action)"
  >
    <AppIcon
      v-if="node.icon"
      :name="node.icon"
      :size="17"
    />
    <template v-else>{{ node.text }}</template>
    <small v-if="node.detail !== undefined">{{ node.detail }}</small>
    <i
      v-if="node.marked"
      class="panel-dot"
      aria-label="有标记"
    />
  </button>
  <component
    :is="node.action ? 'button' : 'div'"
    v-else
    :type="node.action ? 'button' : undefined"
    :disabled="node.action && busy || undefined"
    :class="['panel-' + node.kind, { 'panel-checked': node.checked === true }]"
    :aria-pressed="node.action ? node.checked : undefined"
    @click="node.action && emit('action', node.action)"
  >
    <span><i
      v-if="node.checked !== undefined"
      class="panel-check"
      :aria-label="node.checked ? '已完成' : '未完成'"
    >{{ node.checked ? '✓' : '' }}</i>{{ node.text }}</span>
    <strong>{{ node.value }}</strong>
    <AppIcon
      v-if="node.action && node.checked === undefined"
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
.panel-row {
  align-items: center;
}
.panel-row .panel-text.title {
  margin-right: auto;
}
.panel-grid {
  display: grid;
  gap: 4px;
  align-items: center;
  text-align: center;
  font-variant-numeric: tabular-nums;
}
.panel-grid .panel-button {
  padding: 6px 1px;
  min-height: 34px;
  font-size: 15px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.panel-grid .panel-text {
  margin: 0;
  padding: 4px 0;
}
.panel-grid:has(.panel-button small) :is(.panel-button, .panel-text:empty) {
  min-height: 38px;
  padding-block: 2px;
  line-height: 1.15;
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
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  line-height: 1.45;
  word-break: keep-all;
  text-wrap: balance;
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
.panel-button small {
  font-size: 10px;
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  opacity: 0.85;
}
.panel-button:has(> small) {
  padding-block: 2px;
}
.panel-dot {
  position: absolute;
  top: 4px;
  right: 4px;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--accent, #166556);
}
.primary .panel-dot {
  background: white;
}
.panel-check {
  display: inline-grid;
  place-items: center;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  margin-right: 9px;
  border: 1.5px solid currentColor;
  vertical-align: middle;
  font: 12px/1 system-ui;
}
.panel-checked span {
  color: var(--muted, #526678);
  text-decoration: line-through;
}
.panel-checked .panel-check {
  color: white;
  background: var(--accent, #166556);
}
.panel-button {
  position: relative;
  font: inherit;
  font-size: 13px;
  color: inherit;
  background: var(--surface-muted, #f1f5f4);
  border-radius: 8px;
  border: 1px solid transparent;
  padding: 7px 10px;
}
.panel-button.quiet {
  background: transparent;
}
.panel-button.panel-icon {
  display: inline-grid;
  place-items: center;
  padding: 7px;
}
.panel-button.key {
  font-size: 16px;
  font-weight: 500;
}
.panel-button.accent {
  color: var(--accent, #166556);
  background: color-mix(in srgb, var(--accent, #22826e) 11%, transparent);
  font-weight: 600;
}
.panel-layout button {
  cursor: pointer;
}
/* Busy disables the whole action tree for one round trip, not individual choices. */
.panel-layout button:disabled {
  opacity: 1;
  cursor: progress;
}
.panel-layout button:is(:hover, :focus-visible) {
  background: color-mix(in srgb, var(--accent, #22826e) 12%, transparent);
}
.panel-layout button.primary {
  color: white;
  background: #156b60;
  font-weight: 600;
}
.panel-layout button.primary:hover {
  background: #105a51;
}
.panel-layout button:focus-visible {
  outline: 2px solid var(--accent, #22826e);
  outline-offset: 1px;
}
</style>
