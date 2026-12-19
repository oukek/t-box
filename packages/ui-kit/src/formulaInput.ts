import type { ObjectDirective } from 'vue'

type Field = HTMLInputElement | HTMLTextAreaElement
interface Range { value: string, start: number, end: number }
export interface FormulaInputOptions {
  accepts?: (proposed: string) => boolean
  completed?: () => string | undefined
}
const opening = /[(（]$/
const closing = /^[)）]$/
const paired = /^(?:\(\)|（）)$/

/** Textarea, keypad and search all use DOM offsets (UTF-16). */
export function editFormula(range: Range, key: string, completed?: string): Range {
  let { value, start, end } = range
  if (completed !== undefined && key !== 'backspace' && start === end && end === value.length) {
    value = /^[+\-−*/×÷^%!]/.test(key) ? (completed.startsWith('-') ? '(' + completed + ')' : completed) : ''
    start = end = value.length
  }
  if (key === 'backspace') {
    if (start === end && start > 0) {
      if (opening.test(value[start - 1]!) && closing.test(value[end] ?? '')) {
        end++
      }
      start--
    }
    return { value: value.slice(0, start) + value.slice(end), start, end: start }
  }
  if (start === end && closing.test(key) && closing.test(value[end] ?? '')) {
    return { value, start: start + 1, end: start + 1 }
  }
  if (opening.test(key) || paired.test(key)) {
    const opener = paired.test(key) ? key[0]! : key
    const closer = opener.endsWith('（') ? '）' : ')'
    return {
      value: value.slice(0, start) + opener + value.slice(start, end) + closer + value.slice(end),
      start: start + opener.length,
      end: end + opener.length,
    }
  }
  const caret = start + key.length
  return { value: value.slice(0, start) + key + value.slice(end), start: caret, end: caret }
}

function rangeOf(field: Field): Range {
  return { value: field.value, start: field.selectionStart ?? field.value.length, end: field.selectionEnd ?? field.value.length }
}

function apply(field: Field, edit: Range, notify: boolean) {
  if (field.maxLength >= 0 && edit.value.length > field.maxLength) {
    return
  }
  const changed = field.value !== edit.value
  if (changed) {
    field.value = edit.value
  }
  field.setSelectionRange(edit.start, edit.end)
  // Replacing a confirmed "2" with a fresh "2" still starts a new calculation.
  if (notify) {
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }
}

const controls = new WeakMap<Field, { options?: FormulaInputOptions, controller: AbortController }>()

/** Only intercept individual edits. Paste, drag, undo and marked text stay native. */
export const vFormulaInput: ObjectDirective<Field, FormulaInputOptions | undefined> = {
  mounted(field, { value }) {
    const state = { options: value, controller: new AbortController() }
    controls.set(field, state)
    const options = { signal: state.controller.signal, capture: true }
    let marked: Range | undefined
    let deferred: Range | undefined
    function change(range: Range, key: string) {
      const pairedDelete = key === 'backspace' && range.start === range.end &&
        opening.test(range.value[range.start - 1] ?? '') && closing.test(range.value[range.end] ?? '')
      const completed = state.options?.completed?.()
      if (!pairedDelete && !paired.test(key) && !/^[()（）]$/.test(key) && (key === 'backspace' || completed === undefined)) {
        return
      }
      const edit = editFormula(range, key, completed)
      if (!state.options?.accepts || state.options.accepts(pairedDelete ? range.value : edit.value)) {
        return edit
      }
    }
    field.addEventListener('compositionstart', () => {
      marked = rangeOf(field)
      deferred = undefined
    }, options)
    field.addEventListener('compositionend', (event) => {
      const key = (event as CompositionEvent).data
      const previous = marked
      marked = undefined
      if (!previous || !key || (!/^[()（）]$/.test(key) && !paired.test(key))) {
        return
      }
      const after = previous.value.slice(0, previous.start) + key + previous.value.slice(previous.end)
      if (after === field.value) {
        const edit = change(previous, key)
        if (edit) {
          // Vue commits v-model in its compositionend listener, after capture.
          apply(field, edit, false)
        }
      }
    }, options)
    field.addEventListener('beforeinput', (event) => {
      const input = event as InputEvent
      deferred = undefined
      if (marked || input.isComposing || event.defaultPrevented) {
        return
      }
      const key = input.inputType === 'deleteContentBackward' ? 'backspace' : input.inputType === 'insertText' ? input.data : null
      if (!key || (key !== 'backspace' && key.length !== 1 && !paired.test(key))) {
        return
      }
      const edit = change(rangeOf(field), key)
      if (edit && input.cancelable) {
        event.preventDefault()
        apply(field, edit, true)
      } else {
        deferred = edit
      }
    }, options)
    field.addEventListener('input', () => {
      if (deferred) {
        apply(field, deferred, false)
        deferred = undefined
      }
    }, options)
  },
  updated(field, { value }) {
    const state = controls.get(field)
    if (state) {
      state.options = value
    }
  },
  unmounted(field) {
    controls.get(field)?.controller.abort()
    controls.delete(field)
  },
}
