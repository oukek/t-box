/** Open native modals without defaulting focus to a button or restoring a button opener. */
const textFieldSelector = [
  'input:not([type])',
  ...['text', 'search', 'email', 'password', 'tel', 'url', 'number', 'date', 'datetime-local', 'month', 'time', 'week']
    .map((type) => `input[type="${type}"]`),
  'textarea',
].map((selector) => `${selector}:not(:disabled):not([readonly]):not([aria-hidden]):not([tabindex="-1"])`).join(',')

function isTextField(element: Element | null): boolean {
  return element instanceof HTMLElement && element.matches(textFieldSelector)
}

function firstTextField(dialog: HTMLDialogElement) {
  const fields = [...dialog.querySelectorAll<HTMLElement>(textFieldSelector)]
    .filter((element) => element.getClientRects().length)
  return fields.find((element) => element.hasAttribute('autofocus')) || fields[0]
}

export function showDialog(dialog: HTMLDialogElement) {
  if (dialog.open) {
    return
  }
  const active = dialog.ownerDocument.activeElement
  // Let native dialogs restore a text field on return, but never restore a button or surface.
  if (active instanceof HTMLElement && !isTextField(active)) {
    active.blur()
  }
  // showModal normally focuses the first control, which can also open the mobile keyboard.
  // Keep the subtree inert only during that synchronous native focusing step.
  const inert = dialog.inert
  dialog.inert = true
  try {
    dialog.showModal()
  } finally {
    dialog.inert = inert
  }
  focusAutofocusDialogTextField(dialog)
}

export function focusAutofocusDialogTextField(dialog: HTMLDialogElement) {
  const autofocus = [...dialog.querySelectorAll<HTMLElement>('[autofocus]')]
    .find((element) => isTextField(element) && element.getClientRects().length)
  autofocus?.focus({ preventScroll: true })
}

export function focusFirstDialogTextField(dialog: HTMLDialogElement) {
  firstTextField(dialog)?.focus({ preventScroll: true })
}

export function closeDialog(dialog: HTMLDialogElement | undefined) {
  if (!dialog?.open) {
    return
  }
  const active = dialog.ownerDocument.activeElement
  if (active instanceof HTMLElement && dialog.contains(active)) {
    active.blur()
  }
  dialog.close()
}
