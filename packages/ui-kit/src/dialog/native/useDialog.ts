import { computed, inject, onBeforeUnmount, shallowRef, watch } from 'vue'
import { closeDialog, focusAutofocusDialogTextField, showDialog } from './dialogFocus'
import { dialogScopeKey } from './dialogScope'
import { lockDocumentScroll } from './sheetScroll'

/** Synchronize with the mounted element as well as the prop (including async/initially open views). */
export function useDialog(
  open: () => boolean,
  options: { opened?: () => void, closed?: () => void } = {},
) {
  const dialog = shallowRef<HTMLDialogElement>()
  const scope = inject(dialogScopeKey, undefined)
  const target = computed(() => scope?.enabled.value ? scope.target.value : null)
  const visible = computed(() => scope?.visible.value ?? true)
  let release: (() => void) | undefined
  let local = false
  function measureViewport() {
    const viewport = window.visualViewport
    const element = dialog.value
    if (!element || !viewport || viewport.scale !== 1) {
      return
    }
    element.style.setProperty('--dialog-top', viewport.offsetTop + 'px')
    element.style.setProperty('--dialog-bottom', Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) + 'px')
    element.style.setProperty('--dialog-height', viewport.height + 'px')
  }
  function restore() {
    if (!release) {
      return
    }
    window.visualViewport?.removeEventListener('resize', measureViewport)
    window.visualViewport?.removeEventListener('scroll', measureViewport)
    options.closed?.()
    release()
    release = undefined
    dialog.value?.removeAttribute('data-window-dialog')
    local = false
  }
  function closed() {
    // Native close events are queued: an old event must not unlock a reopened dialog.
    if (!dialog.value?.open) {
      restore()
    }
  }
  watch([open, dialog, target, visible], () => {
    const element = dialog.value
    if (!element) {
      return
    }
    if (open() && (target.value || visible.value)) {
      const scoped = !!target.value
      if (element.open && local === scoped) {
        return
      }
      const reopening = element.open
      if (reopening) {
        closeDialog(element)
        restore()
      }
      local = scoped
      if (scoped && scope) {
        element.setAttribute('data-window-dialog', '')
        element.style.removeProperty('--dialog-top')
        element.style.removeProperty('--dialog-bottom')
        element.style.removeProperty('--dialog-height')
        // The window backdrop and inert content provide modality without a document lock.
        element.setAttribute('open', '')
        release = scope.attach(element)
        if (!reopening && scope.active.value) {
          focusAutofocusDialogTextField(element)
        }
      } else {
        release ??= lockDocumentScroll()
        measureViewport()
        window.visualViewport?.addEventListener('resize', measureViewport)
        window.visualViewport?.addEventListener('scroll', measureViewport)
        showDialog(element)
      }
      if (!reopening) {
        options.opened?.()
      }
    } else if (element.open) {
      closeDialog(element)
      if (local || !visible.value) {
        restore()
      }
    }
  }, { flush: 'post' })
  onBeforeUnmount(() => {
    closeDialog(dialog.value)
    restore()
  })
  return { dialog, closed, target }
}
