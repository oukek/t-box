<script setup lang="ts">
import type { SharedPage } from '@t-box/moments-contracts'
import { MomentsError } from '@t-box/moments-contracts'
import FormControl from '@t-box/ui-kit/FormControl.vue'
import { onMounted, ref } from 'vue'
import NoteView from './NoteView.vue'

const props = defineProps<{
  initial: string
  api?: string
  read?: (code: string, index: number) => Promise<SharedPage>
}>()
const code = ref(props.initial)
const result = ref<SharedPage>()
const index = ref(0)
const error = ref('')
const busy = ref(false)
async function load(i: number) {
  if (busy.value) {
    return
  }
  result.value = undefined
  error.value = ''
  busy.value = true
  try {
    if (props.read) {
      result.value = await props.read(code.value.trim().toLowerCase(), i)
      index.value = i
      return
    }
    const response = await fetch(props.api + '/moments/shared', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'omit',
      cache: 'no-store',
      body: JSON.stringify({ code: code.value.trim().toLowerCase(), index: i }),
    })
    if (!response.ok) {
      throw MomentsError.MOMENTS_INVALID(
        response.status === 404
          ? '分享已结束，或分享码不正确'
          : '暂时无法读取，请重试',
      )
    }
    result.value = (await response.json()).data
    index.value = i
  } catch (e) {
    error.value = e instanceof Error ? e.message : '读取失败'
  } finally {
    busy.value = false
  }
}
onMounted(() => {
  if (code.value) {
    void load(0)
  }
})
</script>

<template>
  <section class="reader" :class="{ embedded: read }">
    <h1 v-if="!read">片刻</h1>
    <form @submit.prevent="load(0)">
      <FormControl
        v-model="code"
        aria-label="分享码"
        placeholder="输入分享码"
        :disabled="busy"
        maxlength="32"
        @update:model-value="result = undefined"
      />
      <button :disabled="busy">查看分享</button>
    </form>
    <p role="status">{{ busy ? '正在读取…' : error }}</p>
    <template v-if="result">
      <h2>{{ result.title }}</h2>
      <NoteView :note="result.note" />
      <nav v-if="result.count > 1">
        <button :disabled="!index" @click="load(index - 1)">上一段</button>
        {{ index + 1 }} / {{ result.count }}
        <button :disabled="index + 1 >= result.count" @click="load(index + 1)">
          下一段
        </button>
      </nav>
    </template>
  </section>
</template>

<style scoped>
.reader {
  box-sizing: border-box;
  width: min(100%, 760px);
  padding: 24px max(16px, env(safe-area-inset-right));
  margin: auto;
  color: #283c49;
  background: #fafaf6;
  min-height: 100dvh;
}
.reader.embedded {
  min-height: 0;
  padding: 0;
  background: transparent;
}
.reader h1,
.reader h2 {
  font-size: 16px;
}
.reader form {
  display: flex;
  gap: 8px;
}
.reader input {
  flex: 1;
  min-width: 0;
}
.reader button {
  border: 0;
  border-radius: 7px;
  padding: 9px;
  color: #284960;
  background: #e3ebed;
}
.reader nav {
  display: flex;
  align-items: center;
  gap: 16px;
}
</style>
