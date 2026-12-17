import type { InjectionKey, Ref } from 'vue'

export interface DialogScope {
  target: Ref<HTMLElement | null>
  enabled: Readonly<Ref<boolean>>
  visible: Readonly<Ref<boolean>>
  active: Readonly<Ref<boolean>>
  attach(dialog: HTMLDialogElement): () => void
}

export const dialogScopeKey: InjectionKey<DialogScope> = Symbol('dialogScope')
