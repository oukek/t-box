import type { ApplicationDestination } from '@t-box/shared'
import type { WindowPlacement } from './geometry'
import { computed, ref } from 'vue'

export interface AppWindow extends WindowPlacement {
  id: number
  space: number
  key: string
  title?: string
  appId: string
  destination: ApplicationDestination
  restoreParams?: Record<string, string> | null
  restoredSession?: boolean
  restoreRevoked?: boolean
  checkpoint?: { releaseId: string, fields: Record<string, string> }
  revision: number
  display: 'visible' | 'minimized'
  order: number
  closing: boolean
  closeError: string
}

function sameDestination(a: ApplicationDestination, b: ApplicationDestination) {
  const entries = Object.entries(a.params ?? {})
  return entries.length === Object.keys(b.params ?? {}).length && entries.every(([key, value]) => b.params?.[key] === value)
}

export function createWindowWorkspace() {
  const windows = ref<AppWindow[]>([])
  const spaces = ref([1])
  const currentSpace = ref(1)
  const localWindows = computed(() => windows.value.filter((item) => item.space === currentSpace.value))
  const activeWindowId = ref<number>()
  const activeWindow = computed(() => windows.value.find((item) => item.id === activeWindowId.value))
  let nextId = 0
  let order = 0
  function activate(item: AppWindow) {
    currentSpace.value = item.space
    item.display = 'visible'
    if (activeWindowId.value !== item.id) {
      activeWindowId.value = item.id
      item.order = ++order
    }
  }
  function enter(destination: ApplicationDestination, revision: number, notify = false, key = destination.appId, title?: string) {
    let item = windows.value.find((window) => window.key === key)
    if (!item) {
      windows.value.push({ id: ++nextId, space: currentSpace.value, key, title, appId: destination.appId, destination, revision, normal: null, layout: 'normal', display: 'visible', order: 0, closing: false, closeError: '' })
      item = windows.value.at(-1)!
    } else if (!sameDestination(item.destination, destination) || ((notify || activeWindowId.value === item.id) && item.revision !== revision)) {
      item.restoredSession = false
      item.checkpoint = undefined
      item.restoreParams = undefined
      item.destination = destination
      item.revision = revision
    }
    activate(item)
    return item
  }
  function clearForeground() {
    activeWindowId.value = undefined
  }
  function latestVisible() {
    return localWindows.value.reduce<AppWindow | undefined>((latest, item) => (
      item.display === 'visible' && (!latest || latest.order < item.order) ? item : latest
    ), undefined)
  }
  function createSpace() {
    let id = 1
    while (spaces.value.includes(id)) {
      id++
    }
    spaces.value.push(id)
    return id
  }
  function selectSpace(id: number) {
    if (!spaces.value.includes(id) || currentSpace.value === id) {
      return false
    }
    clearForeground()
    currentSpace.value = id
    return true
  }
  function move(item: AppWindow, target: number) {
    if (!windows.value.includes(item) || item.closing || item.space === target || !spaces.value.includes(target)) {
      return false
    }
    if (activeWindowId.value === item.id) {
      clearForeground()
    }
    item.space = target
    return true
  }
  function removeEmptySpace(id: number) {
    if (spaces.value.length === 1 || !spaces.value.includes(id) || windows.value.some((item) => item.space === id)) {
      return false
    }
    spaces.value = spaces.value.filter((space) => space !== id)
    if (currentSpace.value === id) {
      selectSpace(spaces.value[0]!)
    }
    return true
  }
  function hide(item: AppWindow) {
    item.display = 'minimized'
    if (activeWindowId.value === item.id) {
      clearForeground()
    }
  }
  function remove(item: AppWindow) {
    hide(item)
    windows.value = windows.value.filter((window) => window.id !== item.id)
  }
  function reset() {
    windows.value = []
    spaces.value = [1]
    currentSpace.value = 1
    order = 0
    clearForeground()
  }
  return { windows, spaces, currentSpace, localWindows, createSpace, selectSpace, move, removeEmptySpace, activeWindow, enter, clearForeground, latestVisible, hide, remove, reset }
}
