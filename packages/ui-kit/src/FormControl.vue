<script lang="ts">
import { defineComponent, getCurrentInstance, h, mergeProps, vModelDynamic, withDirectives } from 'vue'

// Keep the native editing surface for IME, selection, autofill and keyboard access.
export default defineComponent({
  name: 'FormControl',
  inheritAttrs: false,
  props: {
    modelValue: { type: null, default: undefined },
    modelModifiers: Object,
    type: { type: String, default: 'text' },
    multiline: Boolean,
    flat: Boolean,
  },
  emits: ['update:modelValue'],
  setup(props, { attrs, emit }) {
    const instance = getCurrentInstance()!
    return () => {
      const field = h(props.multiline ? 'textarea' : 'input', mergeProps(attrs, {
        'type': props.multiline ? undefined : props.type,
        'class': ['ark-control', { 'ark-control-flat': props.flat }],
        'onUpdate:modelValue': (value: unknown) => emit('update:modelValue', value),
      }))
      if (!instance.vnode.props?.['onUpdate:modelValue']) {
        return field
      }
      return withDirectives(field, [[vModelDynamic, props.modelValue, undefined, props.modelModifiers ?? {}]])
    }
  },
})
</script>

<style>
.ark-control.ark-control:not(:is([type='checkbox'], [type='radio'], [type='range'])):not(.ark-control-flat) {
  box-sizing: border-box;
  min-width: 0;
  max-width: 100%;
  padding: 7px 10px;
  border: 1px solid var(--control-line, #cfd6dd);
  border-radius: 8px;
  box-shadow: none;
  background: #fff;
  color: inherit;
  font: inherit;
}
.ark-control.ark-control:not(:is([type='checkbox'], [type='radio'], [type='range'])):not(.ark-control-flat):hover:where(
    :enabled:not(:read-only)
  ) {
  border-color: var(--control-hover, #a5b1bd);
}
.ark-control.ark-control:not(:is([type='checkbox'], [type='radio'], [type='range'])):not(
    .ark-control-flat
  ):focus:enabled {
  border-color: var(--control-focus, var(--focus-border, #4e667c));
  outline: 1px solid var(--control-focus, var(--focus-border, #4e667c));
  outline-offset: -1px;
}
textarea.ark-control {
  resize: vertical;
}
input.ark-control[type='checkbox'] {
  appearance: none;
  box-sizing: border-box;
  vertical-align: middle;
  width: 16px;
  height: 16px;
  padding: 0;
  border: 1px solid #aaaaaf;
  border-radius: 4px;
  background: white;
  cursor: pointer;
}
input.ark-control[type='checkbox']:checked {
  background: var(--accent, #64516e) center / 13px no-repeat
    url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath d='m3 8 3 3 7-7' fill='none' stroke='white' stroke-width='2'/%3E%3C/svg%3E");
  border-color: transparent;
}
input.ark-control[type='radio'] {
  appearance: none;
  box-sizing: border-box;
  width: 16px;
  height: 16px;
  margin: 0;
  border: 1px solid var(--control-line, #aab8bd);
  border-radius: 50%;
  background: #fff;
  vertical-align: middle;
}
input.ark-control[type='radio']:checked {
  border: 5px solid var(--accent, #387868);
}
input.ark-control[type='range'] {
  appearance: none;
  height: 7px;
  border: 0;
  border-radius: 99px;
  background: var(--progress-track, #dce8e8);
  color: var(--progress-fill, var(--accent, #387868));
}
input.ark-control[type='range']::-webkit-slider-thumb {
  appearance: none;
  width: 18px;
  height: 18px;
  border: 2px solid #fff;
  border-radius: 50%;
  background: currentColor;
  box-shadow: 0 0 0 1px currentColor;
}
input.ark-control[type='range']::-moz-range-thumb {
  width: 14px;
  height: 14px;
  border: 2px solid #fff;
  border-radius: 50%;
  background: currentColor;
  box-shadow: 0 0 0 1px currentColor;
}
input.ark-control[type='number'] {
  appearance: textfield;
}
input.ark-control[type='number']::-webkit-inner-spin-button,
input.ark-control[type='number']::-webkit-outer-spin-button {
  appearance: none;
  margin: 0;
}
.ark-control:focus-visible {
  outline: 1px solid var(--accent, #64516e);
  outline-offset: 1px;
}
</style>
