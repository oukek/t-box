<script setup lang="ts">
import type { CategoryGroup, CategoryPreset } from '@t-box/ledger-contracts'
import { ledgerCategoryIcons as icons } from '@t-box/ledger-contracts'
import { computed, onMounted, reactive, ref, watch } from 'vue'
import AdminButton from '../components/AdminButton.vue'
import AdminCheckbox from '../components/AdminCheckbox.vue'
import AdminDialog from '../components/AdminDialog.vue'
import AdminInput from '../components/AdminInput.vue'
import AdminSelect from '../components/AdminSelect.vue'
import { errorMessage, request, save } from '../core/api'

const rows = ref<CategoryPreset[]>([])
const groups = ref<CategoryGroup[]>([])
const groupOpen = ref(false)
const groupTarget = ref<CategoryGroup>()
const groupForm = reactive({ label: '', type: 'expense', sortOrder: 0 })

const loading = ref(false)
const busy = ref(false)
const open = ref(false)
const error = ref('')
const formError = ref('')
const filter = ref('expense')
const target = ref<CategoryPreset>()
const form = reactive({
  groupId: 'expense-other',
  type: 'expense',
  label: '',
  icon: 'other',
  active: true,
  sortOrder: 100,
})
watch(() => form.type, (type) => {
  if (!groups.value.some((group) => group.id === form.groupId && group.type === type)) {
    form.groupId = `${type}-other`
  }
})
const types = [
  { value: 'expense', label: '支出' },
  { value: 'income', label: '收入' },
]
const visible = computed(() =>
  rows.value.filter((r) => r.type === filter.value),
)
function editGroup(group?: CategoryGroup) {
  groupTarget.value = group
  Object.assign(groupForm, group || { label: '', type: filter.value, sortOrder: groups.value.length })
  formError.value = ''
  groupOpen.value = true
}
async function submitGroup() {
  if (busy.value) {
    return
  }
  busy.value = true
  formError.value = ''
  try {
    await save('/ledger/category-groups' + (groupTarget.value ? '/' + groupTarget.value.id : ''), groupTarget.value ? { label: groupForm.label, sortOrder: groupForm.sortOrder } : groupForm, groupTarget.value ? 'PATCH' : 'POST')
    groupOpen.value = false
    await load()
  } catch (cause) {
    formError.value = errorMessage(cause)
  } finally {
    busy.value = false
  }
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    ;[rows.value, groups.value] = await Promise.all([request<CategoryPreset[]>('/ledger/category-presets'), request<CategoryGroup[]>('/ledger/category-groups')])
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    loading.value = false
  }
}
function edit(row?: CategoryPreset) {
  target.value = row
  form.groupId = row?.groupId || `${filter.value}-other`
  Object.assign(
    form,
    row ?? {
      type: filter.value,
      label: '',
      icon: 'other',
      active: true,
      sortOrder: 100,
    },
  )
  form.groupId = row?.groupId || `${form.type}-other`
  formError.value = ''
  open.value = true
}
async function submit() {
  if (busy.value) {
    return
  }
  busy.value = true
  formError.value = ''
  try {
    const { label, icon, active, sortOrder, groupId } = form
    await save(
      '/ledger/category-presets' + (target.value ? `/${target.value.id}` : ''),
      target.value
        ? { label, icon, active, sortOrder, groupId, revision: target.value.revision }
        : { label, icon, active, sortOrder, groupId, type: form.type },
      target.value ? 'PATCH' : 'POST',
    )
    open.value = false
    await load()
  } catch (e) {
    formError.value = errorMessage(e)
  } finally {
    busy.value = false
  }
}
onMounted(load)
</script>

<template>
  <header class="page-heading">
    <div>
      <p>统一维护收入、支出分类。用户在账本内管理自己的自定义分类。</p>
    </div>
    <div class="actions">
      <AdminButton @click="editGroup()">新增大类</AdminButton>
      <AdminButton
        class="primary"
        :disabled="loading"
        @click="edit()"
      > 新增系统分类</AdminButton><AdminButton :disabled="loading" @click="load">刷新</AdminButton>
    </div>
  </header>
  <p
    v-if="error"
    class="alert"
    role="alert"
  >
    {{ error }}
  </p>
  <section class="panel">
    <div class="actions"><AdminButton
      v-for="group in groups.filter((item) => item.type === filter)"
      :key="group.id"
      @click="editGroup(group)"
    >{{ group.label }} · 编辑</AdminButton></div>
    <div class="panel-heading">
      <h2>{{ filter === "expense" ? "支出分类" : "收入分类" }}</h2>
      <div class="type-filter">
        <AdminSelect
          v-model="filter"
          label="收支类型"
          :options="types"
        />
      </div>
    </div>
    <p class="category-note">
      保存后同步到现有及新建账本。收支类型创建后不可更改；停用不会删除历史账单。
    </p>
    <p v-if="loading" class="empty">正在读取系统分类…</p>
    <div v-else class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>大类 / 小类</th>
            <th>图标</th>
            <th>排序</th>
            <th>状态</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in visible" :key="row.id">
            <td>
              <strong>{{ row.groupLabel || "未分组" }} / {{ row.label }}</strong>
            </td>
            <td>
              {{ icons.find((i) => i.value === row.icon)?.label ?? row.icon }}
            </td>
            <td>{{ row.sortOrder }}</td>
            <td>
              <span class="badge" :class="{ disabled: !row.active }">{{
                row.active ? "已启用" : "已停用"
              }}</span>
            </td>
            <td>
              <AdminButton @click="edit(row)">编辑</AdminButton>
            </td>
          </tr>
        </tbody>
      </table>
      <p v-if="!visible.length" class="empty">暂无系统分类</p>
    </div>
  </section>
  <AdminDialog
    :open="groupOpen"
    :title="groupTarget ? '编辑大类' : '新增大类'"
    :busy="busy"
    @close="groupOpen = false"
  >
    <form id="category-group-form" @submit.prevent="submitGroup"><fieldset :disabled="busy">
      <label>收支类型<AdminSelect
        v-model="groupForm.type"
        label="收支类型"
        :options="types"
        :disabled="!!groupTarget"
      /></label>
      <label>大类名称<AdminInput
        v-model="groupForm.label"
        required
        maxlength="40"
      /></label>
      <label>排序<AdminInput
        v-model.number="groupForm.sortOrder"
        type="number"
        min="0"
        max="100000"
        required
      /></label>
      <p
        v-if="formError"
        class="alert"
        role="alert"
      >{{ formError }}</p>
    </fieldset></form>
    <template #footer><AdminButton :disabled="busy" @click="groupOpen = false">取消</AdminButton><AdminButton
      type="submit"
      form="category-group-form"
      :disabled="busy"
      class="primary"
    >保存大类</AdminButton></template>
  </AdminDialog>
  <AdminDialog
    :open="open"
    :title="target ? '编辑系统分类' : '新增系统分类'"
    description="修改会同步到所有账本；分类标识及历史记录关联保持不变。"
    :busy="busy"
    @close="open = false"
  >
    <form id="category-preset-form" @submit.prevent="submit">
      <fieldset :disabled="busy">
        <p
          v-if="formError"
          class="alert"
          role="alert"
        >
          {{ formError }}
        </p>
        <label>收支类型<AdminSelect
          v-model="form.type"
          label="收支类型"
          :options="types"
          :disabled="!!target || busy"
          required
        /></label>
        <label>所属大类<AdminSelect
          v-model="form.groupId"
          label="所属大类"
          :options="groups.filter((group) => group.type === form.type).map((group) => ({ value: group.id, label: group.label }))"
          required
        /></label>
        <label>分类名称<AdminInput
          v-model="form.label"
          maxlength="40"
          required
        /></label>
        <label>分类图标<AdminSelect
          v-model="form.icon"
          label="分类图标"
          :options="icons"
          required
        /></label>
        <label>排序（越小越靠前）<AdminInput
          v-model.number="form.sortOrder"
          type="number"
          min="0"
          max="100000"
          step="1"
          required
        /></label>
        <label class="category-enabled"><AdminCheckbox v-model="form.active" />启用分类</label>
      </fieldset>
    </form>
    <template #footer>
      <AdminButton :disabled="busy" @click="open = false">取消</AdminButton><AdminButton
        class="primary"
        type="submit"
        form="category-preset-form"
        :disabled="busy"
      >
        {{ busy ? "正在同步…" : "保存并同步" }}
      </AdminButton>
    </template>
  </AdminDialog>
</template>

<style scoped>
.type-filter {
  width: 130px;
}
.category-note {
  margin: 0;
  padding: 16px 24px;
  color: #6d7d78;
  font-size: 13px;
  line-height: 1.7;
  border-bottom: 1px solid #edf1ef;
}
.category-enabled {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 20px;
}
</style>
