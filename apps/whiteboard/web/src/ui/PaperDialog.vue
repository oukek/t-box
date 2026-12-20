<script setup lang="ts">
import type { Paper } from '@t-box/whiteboard-contracts'
import { Modal } from '@t-box/ui-kit'
import FormControl from '@t-box/ui-kit/FormControl.vue'
import { ref } from 'vue'
import { backgrounds } from '../drawing/document'
import PaperPattern from '../drawing/Paper.vue'
import Colors from './Colors.vue'

const props = defineProps<{ paper: Paper, background: string, defaults?: boolean, resume?: boolean, mac?: boolean, cloud?: boolean, accountDefault?: boolean }>()
const emit = defineEmits<{ close: [], apply: [Paper, string, boolean, boolean] }>()
const paper = ref(props.paper)
const background = ref(props.background)
const resume = ref(!!props.resume)
const account = ref(!!props.accountDefault)
const papers: Record<Paper, string> = { plain: '纯色', dots: '点阵', grid: '网格', lines: '横线' }
</script>

<template>
  <Modal
    :open="true"
    :title="defaults ? '新画板偏好' : '画布背景'"
    @close="emit('close')"
  >
    <div class="paper-box">
      <svg width="100%" height="100%">
        <PaperPattern
          :paper="paper"
          :background="background"
          :scale="1"
          :x="0"
          :y="0"
        />
      </svg>
    </div>
    <div class="switcher">
      <button
        v-for="(name, id) in papers"
        :key="id"
        :aria-pressed="id === paper"
        @click="paper = id"
      >
        {{ name }}
      </button>
    </div>
    <Colors
      v-model="background"
      :choices="backgrounds"
      label="背景色"
    />
    <label
      v-if="defaults && mac"
      class="remember"
    ><FormControl v-model="resume" type="checkbox" /> 快捷打开时继续上次画板</label>
    <template v-if="defaults && cloud">
      <label class="remember">
        <FormControl v-model="account" type="checkbox" /> 新画板默认存入账号画板库
      </label>
      <small>开启后，新建和导入的画板会同步原稿及所用图片。已有画板的保存位置不变。</small>
    </template>
    <template #footer><button class="btn" @click="emit('close')">取消</button><button class="btn primary" @click="emit('apply', paper, background, resume, account)">确定</button></template>
  </Modal>
</template>

<style scoped>
.paper-box {
  height: 118px;
  border: 1px solid var(--line);
  border-radius: 12px;
  overflow: hidden;
}
.switcher {
  margin: 12px 0 20px;
}
.remember {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 16px;
}
</style>
