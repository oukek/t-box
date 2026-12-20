<script setup lang="ts">
import type { Link } from '@t-box/whiteboard-contracts'
import type { Editor } from '../drawing/editor'
import { Modal } from '@t-box/ui-kit'
import { computed } from 'vue'
import { fills, palette } from '../drawing/document'
import Colors from './Colors.vue'
import Glyph from './Glyph.vue'

const props = defineProps<{ editor: Editor }>()
const emit = defineEmits<{ close: [] }>()
const ed = props.editor
const { selectedItems, item, edge } = ed
const style = computed(() => selectedItems.value[0] ?? ed.style)
const edges: { value: Link['style'], title: string }[] = [
  { value: 'straight', title: '直线' },
  { value: 'elbow', title: '折线' },
  { value: 'curve', title: '曲线' },
]
const hasText = computed(() => selectedItems.value.some((b) => !b.points && b.kind !== 'image'))
const alignment = [
  ['left', '左对齐'],
  ['center', '水平居中'],
  ['top', '顶对齐'],
  ['middle', '垂直居中'],
  ['horizontal', '水平等距'],
  ['vertical', '垂直等距'],
] as const
</script>

<template>
  <Modal
    :open="true"
    :title="edge ? '连线样式' : selectedItems.length ? '图形与排版' : '绘图样式'"
    @close="emit('close')"
  >
    <div class="styles">
      <template v-if="edge">
        <Colors
          :choices="palette"
          label="颜色"
          :model-value="edge.color"
          @update:model-value="ed.patchEdge({ color: $event })"
        />
        <div v-if="edge.sequence === undefined" class="switcher">
          <button
            v-for="e in edges"
            :key="e.value"
            :aria-pressed="edge.style === e.value"
            @click="ed.patchEdge({ style: e.value })"
          >
            {{ e.title }}
          </button>
        </div>
      </template>
      <template v-else>
        <template v-if="item?.kind !== 'image'">
          <Colors
            label="线条和文字"
            :choices="palette"
            :model-value="style.color"
            @update:model-value="ed.patch({ color: $event })"
          />
          <Colors
            label="填充"
            :choices="fills"
            :model-value="style.fill"
            @update:model-value="ed.patch({ fill: $event })"
          />
          <div class="field">
            线宽
            <div class="switcher">
              <button
                v-for="n in [1, 2, 3, 5, 8, 12]"
                :key="n"
                :aria-pressed="style.weight === n"
                @click="ed.patch({ weight: n })"
              >
                <i :style="{ height: n + 'px' }" />
              </button>
            </div>
          </div>
          <div class="form-line">
            <button
              class="btn compact"
              :aria-pressed="!!style.dash"
              @click="ed.patch({ dash: !style.dash })"
            >
              虚线
            </button>
            <div class="switcher">
              <button
                v-for="n in [1, 0.75, 0.5, 0.25]"
                :key="n"
                :aria-pressed="(style.opacity ?? 1) === n"
                @click="ed.patch({ opacity: n })"
              >
                {{ n * 100 }}%
              </button>
            </div>
          </div>
          <div v-if="item?.kind === 'rect'" class="field">
            圆角
            <div class="switcher">
              <button
                v-for="n in [0, 5, 9, 18, 36]"
                :key="n"
                :aria-pressed="(item.radius ?? 9) === n"
                @click="ed.patch({ radius: n })"
              >
                {{ n }}
              </button>
            </div>
          </div>
          <template v-if="hasText">
            <div class="field">
              字号
              <div class="switcher">
                <button
                  v-for="n in [12, 14, 16, 20, 24, 32]"
                  :key="n"
                  :aria-pressed="style.size === n"
                  @click="ed.patch({ size: n })"
                >
                  {{ n }}
                </button>
              </div>
            </div>
            <div class="form-line">
              <button
                class="btn compact"
                :aria-pressed="!!item?.bold"
                aria-label="粗体"
                @click="ed.patch({ bold: !item?.bold })"
              >
                <Glyph name="bold" />
              </button>
              <div class="switcher">
                <button
                  v-for="(label, i) in ['左对齐', '居中', '右对齐']"
                  :key="i"
                  :aria-pressed="(item?.align ?? 'center') === ['left', 'center', 'right'][i]"
                  @click="ed.patch({ align: i === 0 ? 'left' : i === 1 ? 'center' : 'right' })"
                >
                  {{ label }}
                </button>
              </div>
            </div>
          </template>
        </template>
        <div v-if="selectedItems.length > 1" class="command-grid">
          <button
            v-for="[mode, title] in alignment"
            :key="mode"
            class="btn compact"
            :disabled="(mode === 'vertical' || mode === 'horizontal') && selectedItems.length < 3"
            @click="ed.align(mode)"
          >
            {{ title }}
          </button>
          <button class="btn compact" @click="ed.group()">
            {{
              selectedItems[0].group && selectedItems.every((b) => b.group === selectedItems[0].group)
                ? '取消分组'
                : '组合'
            }}
          </button>
        </div>
        <div v-if="selectedItems.length" class="command-grid">
          <button class="btn compact" @click="ed.order(true)">置于顶层</button>
          <button class="btn compact" @click="ed.order(false)">置于底层</button>
          <button class="btn compact" @click="ed.patch({ locked: !style.locked }, true)">
            <Glyph :name="style.locked ? 'unlock' : 'lock'" :size="15" />{{ style.locked ? '解锁' : '锁定' }}
          </button>
        </div>
      </template>
    </div>
    <template #footer><button class="btn primary" @click="emit('close')">完成</button></template>
  </Modal>
</template>

<style scoped>
.styles {
  display: grid;
  gap: 14px;
}
.styles i {
  display: block;
  width: 22px;
  background: currentColor;
  border-radius: 100px;
}
.command-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}
.styles .btn {
  padding-inline: 6px;
}
</style>
