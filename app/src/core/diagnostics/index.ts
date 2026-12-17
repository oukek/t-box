import type { InjectionKey } from 'vue'
import { watch } from 'vue'
import { identity } from '../session'
import { createDiagnosticJournal } from './journal'

export const diagnostics = createDiagnosticJournal()
export const diagnosticInstance: InjectionKey<ReturnType<typeof diagnostics.open>> = Symbol('diagnosticInstance')

// Invalidate even promises from A that finish after a switch A → B → A.
watch([() => identity.user?.id, () => identity.token], diagnostics.reset, { flush: 'sync' })
