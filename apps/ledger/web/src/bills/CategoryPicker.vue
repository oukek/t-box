<script setup lang="ts">
import type { BillCategory, CategoryId } from '@t-box/ledger-contracts'
import FormControl from '@t-box/ui-kit/FormControl.vue'
import { computed, ref } from 'vue'
import CategoryIcon from '../categories/CategoryIcon.vue'

const props = defineProps<{
  ledgerId: string
  categories: BillCategory[]
  type: 'expense' | 'income'
  disabled?: boolean
}>()
const selected = defineModel<CategoryId>({ required: true })
const search = ref('')
const showSearch = computed(() => props.categories.length > 18)
const groups = computed(() => {
  const query = showSearch.value ? search.value.trim().toLocaleLowerCase() : ''
  const byGroup = new Map<string, { id: string, label: string, categories: BillCategory[] }>()
  const ordered = [...props.categories].sort(
    (a, b) => (a.groupSortOrder ?? 1000) - (b.groupSortOrder ?? 1000),
  )
  for (const category of ordered) {
    const label = category.groupLabel || '未分组'
    if (query && !category.label.toLocaleLowerCase().includes(query) && !label.toLocaleLowerCase().includes(query)) {
      continue
    }
    const id = category.groupId ? `id:${category.groupId}` : `label:${label}`
    let group = byGroup.get(id)
    if (!group) {
      group = { id, label, categories: [] }
      byGroup.set(id, group)
    }
    group.categories.push(category)
  }
  return [...byGroup.values()]
})
</script>

<template>
  <FormControl
    v-if="showSearch"
    v-model="search"
    class="ledger-category-search"
    type="search"
    placeholder="搜索分类"
    aria-label="搜索分类"
    :disabled="disabled"
  />
  <div class="ledger-category-groups" :data-type="type">
    <section
      v-for="group in groups"
      :key="group.id"
      :aria-label="group.label"
    >
      <h3 class="ledger-category-heading">{{ group.label }}</h3>
      <div class="ledger-category-grid">
        <label
          v-for="category in group.categories"
          :key="category.id"
          class="ledger-category-tile"
          :class="{ selected: selected === category.id }"
          :title="category.label"
        >
          <FormControl
            v-model="selected"
            flat
            type="radio"
            name="category"
            :value="category.id"
            :disabled="disabled"
          />
          <CategoryIcon
            :type="category.type"
            :ledger-id="ledgerId"
            :icon="category.icon"
            :icon-id="category.iconId"
            :size="16"
          />
          <span>{{ category.label }}</span>
        </label>
      </div>
    </section>
  </div>
  <p v-if="!groups.length" class="ledger-category-empty">
    {{ categories.length ? '没有找到分类，试试其他关键词。' : '暂无分类，请先添加分类。' }}
  </p>
</template>

<style scoped>
.ledger-category-search {
  width: 100%;
  margin-bottom: 10px;
}
.ledger-category-groups {
  display: grid;
  gap: 12px;
}
.ledger-category-heading {
  margin: 0 0 5px;
  color: var(--muted, #617280);
  font-size: 12px;
  font-weight: 600;
}
.ledger-category-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 64px), 1fr));
  gap: 5px;
}
.ledger-category-tile {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-width: 0;
  min-height: 48px;
  gap: 4px;
  padding: 6px 2px;
  border: 1px solid #edf1f3;
  border-radius: 6px;
  background: #f8fafb;
  color: #6c7e8c;
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.ledger-category-tile > span {
  display: block;
  width: 100%;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  text-align: center;
  line-height: 1.3;
}
.ledger-category-tile input {
  position: absolute;
  opacity: 0;
  width: 1px;
  height: 1px;
}
.ledger-category-tile.selected {
  background: #edf6f3;
  border-color: #bbd8d1;
  color: var(--accent);
}
.ledger-category-groups[data-type='expense'] .ledger-category-tile.selected {
  background: #fbf1ec;
  border-color: #debca9;
  color: var(--expense);
}
.ledger-category-tile:has(input:focus-visible) {
  outline: 2px solid var(--focus-border);
  outline-offset: 1px;
}
.ledger-category-tile:has(input:disabled) {
  cursor: default;
  opacity: 0.6;
}
.ledger-category-empty {
  margin: 12px 0;
  color: var(--muted, #617280);
  font-size: 12px;
}
</style>
