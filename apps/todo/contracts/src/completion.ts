import type { Item } from './model.js'
import { stepOccurs } from './model.js'

/** Apply to a draft, never to the live object until its revision has been saved. */
export function toggleCompletion(draft: Item, now = new Date().toISOString()) {
  draft.done = draft.done ? '' : now
  if (draft.kind === 'period') {
    for (const step of draft.steps) {
      step.done = draft.done
    }
  }
}

export function toggleStepCompletion(draft: Item, id: string, day: string, now = new Date().toISOString()) {
  const step = draft.steps.find((step) => step.id === id)
  if (!step) {
    return
  }
  if (step.repeat) {
    step.completions ||= {}
    if (step.completions[day]) {
      delete step.completions[day]
    } else if (!draft.paused && !draft.done && stepOccurs(draft, step, day)) {
      step.completions[day] = now
    }
    return
  }
  step.done = step.done ? '' : now
  if (draft.kind === 'period') {
    draft.done = draft.steps.every((step) => step.done) ? now : ''
  } else if (!step.done) {
    draft.done = ''
  }
}
