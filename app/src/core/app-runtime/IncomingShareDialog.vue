<script setup lang="ts">
import { Capacitor } from '@capacitor/core'
import { AppIcon, Modal } from '@t-box/ui-kit'
import FormControl from '@t-box/ui-kit/FormControl.vue'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { parseOpenAppArguments } from '../applications'
import { openApplication } from '../navigation'
import { identity } from '../session'
import { appCatalog } from './catalog'
import { collectNativeIncoming, listenForNativeShare } from './incomingNative'
import { assignShare, clearShareSession, dismissIncoming, expireShares, incomingShare, pruneAssignedShare, restoreAssignedShare, shareAwaitingReceipt, shareTarget } from './incomingShares'
import { preferredLinkReceiver, savePreferredLinkReceiver } from './linkReceiver'
import { sweepShareCache } from './shareCache'

const open = ref(false)
const busy = ref(false)
const error = ref('')
const preview = ref('')
const linkPreference = ref<string>()
const rememberLinkApp = ref(false)
const targets = computed(() => {
  const share = incomingShare.value
  if (!share || appCatalog.stale || appCatalog.verifiedAccount !== identity.user?.id) {
    return []
  }
  const eligible = appCatalog.entries.filter((entry) => shareTarget(entry, share))
  const preferred = share.url && eligible.find((entry) => entry.release.appId === linkPreference.value)
  return preferred ? [preferred, ...eligible.filter((entry) => entry !== preferred)] : eligible
})
const hasLinkPreference = computed(() => incomingShare.value?.url && linkPreference.value)

function clearLinkPreference() {
  savePreferredLinkReceiver(identity.user?.id)
  linkPreference.value = undefined
}

watch(() => identity.user?.id, (_, previous) => clearShareSession(!!previous), { flush: 'sync' })
watch(() => appCatalog.revision, () => {
  if (!appCatalog.stale) {
    pruneAssignedShare(appCatalog.entries)
  }
}, { flush: 'sync' })
watch(incomingShare, (share, _previous, onCleanup) => {
  open.value = Boolean(share)
  error.value = ''
  rememberLinkApp.value = false
  linkPreference.value = share?.url ? preferredLinkReceiver(identity.user?.id) : undefined
  const image = share?.files.find((file) => /^image\/(?:jpeg|png|webp|gif|avif|heic|heif)$/i.test(file.type))
  if (!image) {
    preview.value = ''
    return
  }
  const url = URL.createObjectURL(image)
  preview.value = url
  onCleanup(() => URL.revokeObjectURL(url))
}, { immediate: true, flush: 'sync' })

async function receive(appId: string) {
  const share = incomingShare.value
  if (!share || busy.value) {
    return
  }
  busy.value = true
  error.value = ''
  try {
    const entry = targets.value.find((item) => item.release.appId === appId)
    const target = shareTarget(entry, share)
    if (share.selectReceiver) {
      if (!target) {
        error.value = '此应用已无法接收此内容，请重新选择。'
        return
      }
      share.selectReceiver({ appId, target, remember: rememberLinkApp.value })
      return
    }
    const destination = parseOpenAppArguments({ appId, params: { incomingShare: '1' } })
    if (!assignShare(entry, identity.user?.id, target)) {
      error.value = '此应用已无法接收文件，请重新选择。'
      return
    }
    await openApplication(destination, { windowKey: share.windowKey || target?.windowKey || appId })
  } catch (cause) {
    restoreAssignedShare(share.id)
    error.value = cause instanceof Error ? cause.message : '无法打开接收应用，请重试'
  } finally {
    busy.value = false
  }
}
function close() {
  if (incomingShare.value?.openWith) {
    void discard()
  } else {
    open.value = false
  }
}
async function discard() {
  if (busy.value) {
    return
  }
  busy.value = true
  try {
    await dismissIncoming()
  } catch {
    error.value = '无法移除此分享，请重试。'
  } finally {
    busy.value = false
  }
}

let timer: ReturnType<typeof setInterval> | undefined
let nativeListener: { remove(): Promise<void> } | undefined
let reading = false
let disposed = false

async function pollNative() {
  if (reading || document.hidden || disposed) {
    return
  }
  expireShares()
  const account = identity.user?.id
  reading = true
  try {
    const value = await collectNativeIncoming(!incomingShare.value && !shareAwaitingReceipt())
    if (value && account && account !== identity.user?.id) {
      await value.discard()
      return
    }
    if (value && !disposed && !incomingShare.value && !shareAwaitingReceipt()) {
      incomingShare.value = value
    }
  } catch { /* Older shells may not implement receiving. */ } finally {
    reading = false
  }
}

onBeforeUnmount(() => {
  disposed = true
  clearInterval(timer)
  window.removeEventListener('focus', pollNative)
  document.removeEventListener('visibilitychange', pollNative)
  void nativeListener?.remove().catch(() => {})
})

onMounted(async () => {
  const ios = Capacitor.getPlatform() === 'ios'
  if (window.__TBOX_DESKTOP_KEY__ || ios) {
    void pollNative()
    window.addEventListener('focus', pollNative)
    document.addEventListener('visibilitychange', pollNative)
    timer = setInterval(pollNative, 5000)
    if (ios) {
      void listenForNativeShare(pollNative).then((listener) => {
        if (disposed) {
          return listener.remove()
        }
        nativeListener = listener
      }).catch(() => {})
    }
  }
  const match = /^#receive-share=([a-f0-9-]{36})$/.exec(location.hash)
  if (!('caches' in window) || (!match && !(await caches.has('tbox-incoming-share-v1')))) {
    return
  }
  if (match) {
    history.replaceState(null, '', location.pathname + location.search)
  }
  const owner = identity.user?.id
  const pending = await sweepShareCache().catch(() => [])
  for (const packet of pending) {
    if (match && packet.id !== match[1]) {
      continue
    }
    const data = await packet.response.formData().catch(() => undefined)
    if (!data || (owner && owner !== identity.user?.id)) {
      await packet.discard()
      continue
    }
    if (!disposed && !incomingShare.value && !shareAwaitingReceipt()) {
      const { id, expiresAt, discard } = packet
      incomingShare.value = { id, expiresAt, discard, text: ['title', 'text', 'url'].map((k) => data.get(k)).filter(Boolean).join('\n'), files: data.getAll('files').filter((f): f is File => f instanceof File) }
      break
    }
  }
})
</script>

<template>
  <button
    v-if="incomingShare && !open"
    type="button"
    class="button button-secondary pending-share"
    @click="open = true"
  ><AppIcon name="share" :size="16" /> 待接收的分享</button>
  <Modal
    :open="open"
    :title="incomingShare?.openWith ? '打开方式' : '选择应用接收'"
    :busy="busy"
    @close="close"
  >
    <template v-if="incomingShare">
      <img
        v-if="preview"
        class="share-preview"
        :src="preview"
        alt="分享图片预览"
        @error="preview = ''"
      >
      <p v-if="incomingShare.files.length" class="share-filenames">{{ incomingShare.files.map(file => file.name).join('、') }}</p>
      <small v-if="incomingShare.files.length" class="muted">临时文件自接收起保留 10 分钟，过期后请重新分享。</small>
      <p v-if="incomingShare.action" class="share-copy">动作 · {{ incomingShare.action.id }}<br>{{ JSON.stringify(incomingShare.action.params) }}</p>
      <p v-if="incomingShare.url" class="share-copy">{{ incomingShare.url }}</p>
      <p v-if="incomingShare.text" class="share-copy">{{ incomingShare.text.slice(0, 180) }}{{ incomingShare.text.length > 180 ? '…' : '' }}</p>
      <p v-if="incomingShare.openWith" class="muted">选择应用即同意将以上内容交给它。取消后不会发送。</p>
      <p v-if="error" role="alert">{{ error }}</p>
      <p v-if="appCatalog.loading" role="status">正在查找可接收的应用…</p>
      <p v-else-if="appCatalog.stale">联网确认应用权限后才能交付，请稍后重试。</p>
      <p v-else-if="!targets.length">当前没有可接收此内容的应用。</p>
      <div class="share-targets">
        <button
          v-for="entry in targets"
          :key="entry.release.manifest.id"
          type="button"
          class="button"
          :class="{ 'button-secondary': !incomingShare.url || entry.release.appId !== linkPreference }"
          :disabled="busy"
          @click="receive(entry.release.manifest.id)"
        ><span>{{ (entry.installedRelease ?? entry.release).manifest.name }}<small v-if="incomingShare.url && entry.release.appId === linkPreference"> · 默认</small></span><AppIcon name="right" :size="16" /></button>
      </div>
      <label v-if="incomingShare.url && targets.length" class="link-preference">
        <FormControl
          v-model="rememberLinkApp"
          type="checkbox"
          :disabled="busy"
        />
        设为此设备网页链接的默认应用
      </label>
    </template>
    <template #footer>
      <button
        v-if="hasLinkPreference"
        type="button"
        class="button button-secondary"
        :disabled="busy"
        @click="clearLinkPreference"
      >清除默认</button>
      <button
        type="button"
        class="button button-secondary"
        :disabled="busy"
        @click="discard"
      >{{ incomingShare?.openWith ? '取消' : '放弃接收' }}</button>
      <button
        v-if="!incomingShare?.openWith"
        type="button"
        class="button button-secondary"
        :disabled="busy"
        @click="close"
      >稍后处理</button>
    </template>
  </Modal>
</template>

<style scoped>
.share-preview {
  display: block;
  width: 100%;
  max-height: 32dvh;
  object-fit: contain;
  border-radius: 8px;
  background: var(--surface-muted, #f4f6f7);
}
.share-filenames,
.share-copy {
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.share-targets {
  display: grid;
  gap: 8px;
}
.share-targets .button {
  display: flex;
  justify-content: space-between;
}
.link-preference {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
}
.pending-share {
  position: fixed;
  left: max(16px, env(safe-area-inset-left));
  bottom: calc(84px + env(safe-area-inset-bottom));
  z-index: 100;
}
</style>
