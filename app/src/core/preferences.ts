import type { DesktopIconSize } from '@t-box/app-contracts'
import {
  isDesktopIconSize,
} from '@t-box/app-contracts'
import { reactive, readonly, watch } from 'vue'
import { identity } from './session'

interface Preferences {
  assistantPlacement: 'floating' | 'left' | 'right'
  iconSize: DesktopIconSize
}
const defaults = (): Preferences => ({
  iconSize: 'medium',
  assistantPlacement: 'floating',
})
const state = reactive(defaults())
export const preferences = readonly(state)
const storageKey = (userId: string) => `tbox.preferences.v1:${userId}`
const guestIconSizeKey = 'tbox.preferences.guest-icon-size.v1'

// Signing out restores the independent guest icon size and the other defaults.
watch(
  () => identity.user?.id,
  (id) => {
    const values = defaults()
    try {
      const saved: unknown = id
        ? JSON.parse(localStorage.getItem(storageKey(id)) || 'null')
        : { iconSize: localStorage.getItem(guestIconSizeKey) }
      if (saved && typeof saved === 'object') {
        const placement = (saved as Record<string, unknown>).assistantPlacement
        if (placement === 'left' || placement === 'right' || placement === 'floating') {
          values.assistantPlacement = placement
        }
        const value = (saved as Record<string, unknown>).iconSize
        if (isDesktopIconSize(value)) {
          values.iconSize = value
        }
      }
    } catch {
      /* Unavailable or invalid storage falls back to device defaults. */
    }
    Object.assign(state, values)
  },
  { immediate: true },
)

export function setPreference<K extends keyof Preferences>(
  key: K,
  value: Preferences[K],
) {
  if (key === 'iconSize' && !isDesktopIconSize(value)) {
    return
  }
  if (key === 'assistantPlacement' && !['floating', 'left', 'right'].includes(value)) {
    return
  }
  state[key] = value
  const id = identity.user?.id
  try {
    if (id) {
      localStorage.setItem(storageKey(id), JSON.stringify(state))
    } else if (key === 'iconSize') {
      localStorage.setItem(guestIconSizeKey, state.iconSize)
    }
  } catch {
    /* Preferences remain usable in memory when storage is blocked. */
  }
}
