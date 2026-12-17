let pending: AbortController | undefined
export function cancelCommandFocus() {
  pending?.abort()
  pending = undefined
}

// A newly opened cross-origin WKWebView frame can receive focus before its
// input is focusable. Let WebKit deliver the first keystroke (including IME).
export function focusCommandInput(field?: HTMLInputElement | HTMLTextAreaElement | null) {
  cancelCommandFocus()
  if (!field?.isConnected || field.disabled) {
    return
  }
  field.focus()
  if (document.activeElement === field || !document.hasFocus()) {
    return
  }
  const controller = new AbortController()
  pending = controller
  const options = { capture: true, signal: controller.signal }
  field.scrollIntoView({ block: 'nearest' })
  const ring = field.animate([
    { outline: '2px solid #3b7859', outlineOffset: '1px' },
    { outline: '2px solid #3b7859', outlineOffset: '1px' },
  ], { duration: Infinity })
  controller.signal.addEventListener('abort', () => ring.cancel(), { once: true })
  window.addEventListener('blur', cancelCommandFocus, options)
  document.addEventListener('pointerdown', cancelCommandFocus, options)
  document.addEventListener('focusin', cancelCommandFocus, options)
  document.addEventListener('keydown', (event) => {
    if (['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) {
      return
    }
    cancelCommandFocus()
    if (!event.metaKey && !event.ctrlKey && !event.altKey && !event.defaultPrevented &&
      (event.key.length === 1 || event.key === 'Process' || event.keyCode === 229) &&
      field.isConnected && !document.querySelector('dialog[open]')) {
      field.focus()
    }
  }, options)
}
