<script setup lang="ts">
import FormControl from './FormControl.vue'
import UserAvatar from './UserAvatar.vue'

defineProps<{ accounts: readonly { id: string, nickname: string, avatarUrl?: string }[], disabled?: boolean, readonly?: boolean, legend?: string }>()
const selected = defineModel<string>({ required: true })
</script>

<template>
  <fieldset class="account-choices" :disabled="disabled">
    <legend>{{ legend || (readonly ? '关联的账号' : '选择账号') }}</legend>
    <label
      v-for="account in accounts"
      :key="account.id"
      class="account-choice"
    >
      <FormControl
        v-if="!readonly"
        v-model="selected"
        type="radio"
        name="account-choice"
        :value="account.id"
      />
      <UserAvatar
        :src="account.avatarUrl"

        :size="36"
      />
      <span><strong>{{ account.nickname }}</strong><small>账号 ID：{{ account.id }}</small></span>
    </label>
  </fieldset>
</template>

<style scoped>
.account-choices {
  margin: 0;
  padding: 0;
  border: 0;
  display: grid;
  gap: 8px;
  min-width: 0;
}
.account-choices legend {
  margin-bottom: 8px;
}
.account-choice {
  display: flex;
  align-items: center;
  gap: 10px;
  border: 1px solid var(--control-line, #cfd6dd);
  border-radius: 10px;
  padding: 12px;
}
.account-choice > input[type='radio'] {
  flex: none;
}
.account-choice span {
  min-width: 0;
  display: grid;
  gap: 4px;
}
.account-choice small {
  font-size: 11px;
  overflow-wrap: anywhere;
  color: var(--text-secondary, #667085);
}
.account-choice:has(input:checked) {
  border-color: var(--accent, #267468);
}
</style>
