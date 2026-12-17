import type { DriveItem, Resource } from '@t-box/shared'
import { computed, onMounted, onScopeDispose, ref, watch } from 'vue'
import { chooseFileReceiver } from '../../core/app-runtime/incomingShares'
import { exportWorkspaceFile } from '../../core/app-runtime/workspaceRoutes'
import { request } from '../../core/network'
import { identity } from '../../core/session'
import { resourceBlob, uploadResource } from './resourcesApi'

export const views = { files: '我的文件', recent: '最近使用', favorite: '收藏', trash: '回收站' }
export const titles = { mkdir: '新建目录', copy: '复制到', move: '移动到', delete: '永久删除', detail: '文件详情' }
type View = keyof typeof views
type Panel = keyof typeof titles
interface Capacity { bytes: number, maxBytes: number, files: number, maxFiles: number }

export function useLibrary() {
  const items = ref<DriveItem[]>([])
  const view = ref<View>('files')
  const source = ref('')
  const parent = ref<string | null>(null)
  const selected = ref<DriveItem>()
  const image = ref<Resource | null>(null)
  const panel = ref<Panel>()
  const quota = ref<Capacity>()
  const error = ref('')
  const busy = ref(false)
  const name = ref('')
  const target = ref('')
  const lifetime = new AbortController()
  const { signal } = lifetime
  const index = computed(() => new Map(items.value.map((row) => [row.id, row])))
  function path(id: string | null) {
    const result: DriveItem[] = []
    for (let row = id && index.value.get(id); row; row = row.parent && index.value.get(row.parent)) {
      result.unshift(row)
    }
    return result
  }
  const crumbs = computed(() => path(parent.value))
  const available = computed(() => items.value.filter((item) => !path(item.parent).some((row) => row.trashed)))
  const folders = computed(() => [{ label: '我的文件', value: 'root' }, ...available.value
    .filter((item) => !item.file && !item.trashed && !path(item.id).some((row) => row.id === selected.value?.id))
    .map((item) => ({ label: path(item.id).map((row) => row.name).join(' / '), value: item.id }))])
  const rows = computed(() => available.value.filter((item) => {
    if (view.value === 'trash') {
      return item.trashed
    }
    if (item.trashed) {
      return false
    }
    if (view.value === 'recent') {
      return item.recent > 0
    }
    if (view.value === 'favorite') {
      return item.favorite
    }
    return source.value ? item.file?.source === source.value : item.parent === parent.value
  }).sort((a, b) => view.value === 'recent' ? b.recent - a.recent : Number(!!a.file) - Number(!!b.file)))
  function close() {
    selected.value = panel.value = undefined
    image.value = null
    error.value = ''
  }
  function navigate(next: View, folder: string | null = null) {
    close()
    view.value = next
    source.value = ''
    parent.value = folder
  }
  function show(next: Panel, item?: DriveItem) {
    selected.value = item
    panel.value = next
    target.value = 'root'
    error.value = name.value = ''
  }
  async function load() {
    const [listing, capacity] = await Promise.all([
      request<{ data: DriveItem[] }>('/resources/library', { signal }),
      request<{ data: Capacity }>('/resources/quota', { signal }),
    ])
    signal.throwIfAborted()
    items.value = listing.data
    quota.value = capacity.data
    if (parent.value && (!index.value.has(parent.value) || crumbs.value.some((item) => item.trashed))) {
      navigate('files')
    }
  }
  async function run(operation: () => Promise<void>) {
    if (busy.value || signal.aborted) {
      return
    }
    busy.value = true
    error.value = ''
    try {
      await operation()
    } catch (cause) {
      if (!signal.aborted && !(cause instanceof DOMException && cause.name === 'AbortError')) {
        error.value = cause instanceof Error ? cause.message : '操作失败，请重试'
      }
    } finally {
      busy.value = false
    }
  }
  function change(action: string, item?: DriveItem, extra = {}) {
    signal.throwIfAborted()
    return request('/resources/library', {
      method: 'POST',
      signal,
      timeoutMs: 120000,
      body: JSON.stringify({ action, id: item?.id, ...extra }),
    })
  }
  function update(action: 'mkdir' | 'move' | 'copy' | 'trash' | 'restore' | 'delete' | 'favorite', item = selected.value) {
    return run(async () => {
      await change(action, item, {
        parent: action === 'mkdir' ? parent.value : target.value === 'root' ? null : target.value,
        name: name.value,
        favorite: !item?.favorite,
      })
      close()
      await load()
    })
  }
  function upload(files: File[]) {
    return run(async () => {
      try {
        for (const file of files) {
          signal.throwIfAborted()
          await uploadResource(file, parent.value, signal)
        }
        source.value = ''
      } finally {
        if (!signal.aborted) {
          await load()
        }
      }
    })
  }
  function open(item: DriveItem) {
    return run(async () => {
      await change('recent', item)
      signal.throwIfAborted()
      item.recent = Date.now()
      if (item.file) {
        show('detail', item)
      } else {
        navigate('files', item.id)
      }
    })
  }
  function deliver(resource: Resource, action: 'save' | 'open') {
    return run(async () => {
      const blob = await resourceBlob(resource, signal)
      signal.throwIfAborted()
      const file = new File([blob], resource.name, { type: resource.mimeType })
      if (action === 'open') {
        chooseFileReceiver(file)
        close()
      } else {
        await exportWorkspaceFile(file, 'save', signal, () => signal.throwIfAborted())
      }
    })
  }
  const refresh = () => run(load)
  onMounted(refresh)
  function dispose() {
    lifetime.abort()
    items.value = []
    quota.value = undefined
    close()
  }
  watch(() => identity.user?.id, dispose, { flush: 'sync' })
  onScopeDispose(dispose)
  return { view, parent, crumbs, source, panel, selected, rows, folders, image, quota, name, target, busy, error, close, show, navigate, refresh, open, deliver, update, upload }
}
