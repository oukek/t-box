<script setup lang="ts">
import type { AppClient } from '@t-box/app-sdk'
import type { Diagram, DiagramKind } from '@t-box/whiteboard-contracts'
import type { Fragment } from '../drawing/document'
import { Modal, SheetSelect } from '@t-box/ui-kit'
import FormControl from '@t-box/ui-kit/FormControl.vue'
import { diagramNames, diagramSpec, parseDiagram, validateDiagram } from '@t-box/whiteboard-contracts'
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { uuid } from '../drawing/document'
import Thumbnail from '../drawing/Thumbnail.vue'
import Glyph from '../ui/Glyph.vue'
import { arrangements } from './layout'
import { examples, parseOutline } from './parse'
import { diagramOptions } from './templates'

const props = defineProps<{
  client: AppClient
  ai: boolean
  initial?: string
  kind?: DiagramKind
  mode?: 'text' | 'ai' | 'json'
}>()
const emit = defineEmits<{ close: [], insert: [Fragment, string], check: [] }>()
const mode = ref(props.mode === 'ai' && !props.ai ? 'text' : (props.mode ?? 'text'))
const type = ref<DiagramKind>(props.kind ?? 'flow')
const draft = ref({ text: '', ai: '', json: '', [mode.value]: props.initial ?? '' })
const value = computed({
  get: () => draft.value[mode.value],
  set: (v) => {
    draft.value[mode.value] = v
  },
})
const diagram = shallowRef<Diagram>()
const alternative = ref(false)
const choices = computed(() => diagram.value
  ? arrangements(diagram.value, window.innerWidth, Math.max(80, window.innerHeight - 180))
  : [])
const preview = computed(() => choices.value[alternative.value ? 1 : 0])
const busy = ref(false)
const error = ref('')
const uncertain = ref(false)
const title = computed(() =>
  mode.value === 'ai' ? '描述生成图形' : mode.value === 'json' ? '导入图形规范' : '文字转图',
)
let key = ''
let prior = ''
let controller: AbortController | undefined
const sample = computed(() =>
  mode.value === 'json' ? JSON.stringify(diagramSpec.example, null, 2) : examples[type.value],
)
watch([mode, type, value], () => {
  diagram.value = undefined
  error.value = ''
  uncertain.value = false
})
watch(
  () => props.ai,
  (enabled) => {
    if (!enabled && mode.value === 'ai' && !diagram.value && !busy.value && !uncertain.value) {
      mode.value = 'text'
    }
  },
)
async function generate() {
  if (!value.value.trim() || busy.value) {
    return
  }
  const source = value.value.trim()
  alternative.value = false
  try {
    if (mode.value === 'ai') {
      const signature = JSON.stringify([type.value, source])
      if (prior !== signature) {
        key = uuid()
        prior = signature
      }
      busy.value = true
      uncertain.value = false
      controller = new AbortController()
      const result = await props.client.api.invoke<{ diagram: Diagram }>(
        'generate',
        { type: type.value, description: source },
        { idempotencyKey: key, signal: controller.signal, timeoutMs: 120000 },
      )
      if (controller.signal.aborted) {
        return
      }
      diagram.value = validateDiagram(result.diagram, type.value)
      prior = ''
    } else {
      diagram.value = mode.value === 'json' ? parseDiagram(source) : parseOutline(source, type.value)
    }
  } catch (e) {
    if (controller?.signal.aborted) {
      return
    }
    const code = (e as { code?: string })?.code ?? ''
    if (mode.value === 'ai') {
      uncertain.value = ![
        'BOARD_UNAVAILABLE',
        'BOARD_GENERATION',
        'BOARD_FORMAT',
        'BOARD_ACCESS',
        'PERMISSION_DENIED',
        'QUOTA_INSUFFICIENT',
      ].some((c) => code.endsWith(c))
      if (!uncertain.value) {
        prior = ''
      }
      error.value = uncertain.value
        ? '暂未收到生成结果。可用同一请求重新查询，避免重复提交。'
        : '没有得到可编辑的图形，请稍后再试，或改用文字转图。'
    } else {
      error.value = e instanceof Error ? e.message : '内容不符合图形规范，请检查后重试'
    }
  } finally {
    busy.value = false
    if (mode.value === 'ai') {
      emit('check')
    }
  }
}
function close() {
  if (!busy.value) {
    emit('close')
  }
}
function insert() {
  if (diagram.value && preview.value) {
    emit('insert', preview.value, diagram.value.title)
  }
}
onBeforeUnmount(() => controller?.abort())
</script>

<template>
  <Modal
    :open="true"
    :title="preview ? '预览图形' : title"
    class="diagram-dialog"
    :busy="busy"
    @close="close"
  >
    <div
      v-if="busy"
      class="working"
      role="status"
    >
      <span class="spinner" />正在整理节点与连线…<small>生成后先预览，确认后才会放入画板</small>
    </div>
    <template v-else>
      <div v-if="!preview" class="diagram-form">
        <div class="diagram-options" :class="{ 'with-kind': mode !== 'json' }">
          <div class="switcher">
            <button :aria-pressed="mode === 'text'" @click="mode = 'text'">文字转图</button>
            <button
              v-if="ai || mode === 'ai'"
              :aria-pressed="mode === 'ai'"
              @click="mode = 'ai'"
            >
              <Glyph name="sparkle" :size="15" />AI 生成
            </button>
            <button :aria-pressed="mode === 'json'" @click="mode = 'json'">图形 JSON</button>
          </div>
          <label
            v-if="mode !== 'json'"
            class="field diagram-kind"
          ><span>图形类型</span><SheetSelect
            v-model="type"
            label="图形类型"
            :options="diagramOptions"
          /></label>
        </div>
        <label class="field">
          <span>{{ mode === 'ai' ? '描述你的需求' : mode === 'json' ? '方舟图形规范 v1' : '输入内容' }}</span>
          <FormControl
            v-model="value"
            multiline
            :maxlength="mode === 'ai' ? 4000 : 32000"
            :rows="6"
            :aria-label="mode === 'ai' ? '描述你的需求' : '输入内容'"
            :placeholder="
              mode === 'ai'
                ? '例如，画一个退款审核流程，标出客户、客服和财务的交接，以及被驳回后如何重新提交。'
                : sample
            "
          />
        </label>
        <small v-if="mode === 'ai'">仅发送描述和图形类型，不附带原稿和图片。费用按当前账号的使用模式计算。</small>
        <div v-else class="form-line">
          <small>{{
            mode === 'json'
              ? '仅解析节点和连线，不执行代码。'
              : type === 'swimlane'
                ? '每一步写成「角色：动作」，用箭头连接。'
                : type === 'mind' || type === 'org'
                  ? '用缩进表示上、下级关系。'
                  : '使用 → 或 -> 连接步骤，分支另起一行。'
          }}
            本机处理。</small>
          <button class="link" @click="value = sample">填入示例</button>
        </div>
      </div>
      <template v-else-if="diagram">
        <div class="form-line preview-title">
          <strong :title="diagram.title">{{ diagram.title }}</strong><small>{{ diagramNames[diagram.type] }} · {{ diagram.nodes.length }} 个节点 ·
            {{ diagram.edges.length }} 条连线</small>
        </div>
        <div class="diagram-preview"><Thumbnail :doc="preview" :padding="16" /></div>
        <div class="form-line">
          <button class="link" @click="diagram = undefined">返回修改</button>
          <button
            v-if="choices.length > 1"
            class="link"
            @click="alternative = !alternative"
          >
            切换布局
          </button>
        </div>
      </template>
    </template>
    <template #footer>
      <button
        v-if="!busy"
        class="btn"
        @click="close"
      >取消</button>
      <button
        v-if="preview && !busy"
        class="btn primary"
        @click="insert"
      >插入画板</button>
      <button
        v-else-if="!busy"
        class="btn primary"
        :disabled="!value.trim() || (mode === 'ai' && !ai && !uncertain)"
        @click="generate"
      >
        {{ uncertain ? '查询结果' : mode === 'ai' ? '生成并预览' : '预览' }}
      </button>
    </template>
  </Modal>
  <Modal
    :open="!!error"
    title="画板"
    @close="error = ''"
  ><p>{{ error }}</p>
    <template #footer><button class="btn primary" @click="error = ''">知道了</button></template></Modal>
</template>

<style scoped>
.diagram-form,
.diagram-options {
  display: grid;
  gap: 14px;
}
.diagram-form :deep(textarea) {
  min-height: 126px;
  line-height: 1.65;
}
.diagram-preview {
  border: 1px solid var(--line);
  background: #f7faf9;
  border-radius: 14px;
  height: clamp(158px, 39vh, 340px);
  margin: 12px 0;
}
.working {
  height: 188px;
  display: grid;
  place-content: center;
  justify-items: center;
  gap: 12px;
}
.preview-title strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.preview-title small {
  flex: none;
}
@media (max-height: 600px) {
  .diagram-options,
  .diagram-form {
    gap: 8px;
  }
  .diagram-form :deep(textarea) {
    min-height: 64px;
    height: clamp(64px, calc(85dvh - 258px), 146px);
  }
  .diagram-preview {
    margin: 7px 0;
    height: clamp(84px, calc(85dvh - 184px), 300px);
  }
  .working {
    height: min(155px, 40dvh);
  }
}
@media (max-height: 600px) and (min-width: 500px) {
  .diagram-options.with-kind {
    grid-template-columns: 1fr minmax(120px, 30%);
    align-items: center;
  }
  .diagram-kind > span {
    display: none;
  }
}
</style>
