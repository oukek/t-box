<script setup lang="ts">
import type { ApplicationManifest, RuntimeDescriptor } from '@t-box/app-contracts'
import type { LaunchStage } from './launchState'
import type { ApplicationPackage, ResourceProgress } from './resources/contracts'
import { SdkErrorCode } from '@t-box/app-sdk'
import { AppIcon } from '@t-box/ui-kit'
import { computed, inject, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { allowsExternalMedia, applicationFramePolicy } from '../../applications/public-entries'
import { ErrorCode } from '../../error-codes'
import { getApplication, parseOpenAppArguments } from '../applications'
import { appleWindow } from '../desktop/compositor/apple'
import { panelFor, bridge as quickBridge } from '../desktop/quick/panel'
import { windowRecovery } from '../desktop/windows/restorePoints'
import { diagnosticInstance, diagnostics } from '../diagnostics'
import { backFromApplication } from '../navigation'
import { request } from '../network'
import { identity } from '../session'
import ApplicationLaunch from './ApplicationLaunch.vue'
import { connectRuntime, descriptor } from './bridge'
import { appCatalog, refreshCatalog, settleInitialInstallation } from './catalog'
import { iframeContainer } from './containers/iframe'
import { watchFirstContact } from './containers/startup'
import { checkDevelopmentEntry } from './developmentEntry'
import bootstrapSource from './isolated-bootstrap.js?raw'
import { isolatedDocument, mountIsolatedFrame } from './isolatedFrame'
import { launchStateKey } from './launchState'
import { localApplications } from './localApplications'
import { applicationResources, runtimePackage } from './resources'
import { LaunchRecovery } from './resources/recovery'
import { measureLaunch } from './resources/telemetry'
import { manifestForRuntime, runningManifests } from './runningManifest'
import { APPLICATION_FRAME_SANDBOX, LOCAL_FRAME_SANDBOX } from './sandbox'
import { acquireNativeStart } from './startupQueue'
import { applicationWindowKey } from './windowContext'
import { windowFaults } from './windowFaults'
import { windowVisibleKey } from './windowResources'

const props = defineProps<{
  appId: string
  nativeWindow?: boolean
  params: Record<string, string>
  openRevision: number
  initializeStorage?: (runtime: RuntimeDescriptor) => Promise<void>
  persistentNavigation?: boolean
}>()
const windowKey = inject(applicationWindowKey, props.appId)
const instance = inject(diagnosticInstance, () => diagnostics.open(props.appId), true)
const launch = inject(launchStateKey, undefined)
launch?.registerWebRuntime()
const stage = ref<LaunchStage>('resolving')
const application = computed(() => getApplication(props.appId))
function updateStage(value: LaunchStage) {
  stage.value = value
  launch?.update(value)
}
const locationOrigin = location.origin
const nativeHost = window.Capacitor?.isNativePlatform?.() === true
const localFrame = nativeHost || !!window.__TBOX_DESKTOP_KEY__
let isolated: (ReturnType<typeof isolatedDocument> & { bundle: Map<string, Blob> }) | undefined
let mounting: AbortController | undefined
// The SDK watches the installation once connected. Cover the asynchronous
// descriptor, verification and sandbox setup that happen before that watcher.
function launchAccess() {
  const entry = appCatalog.entries.find((item) => item.release.appId === props.appId)
  const install = entry?.installation
  return {
    user: identity.user?.id,
    token: identity.token,
    baseline: entry?.localOnly === true,
    active: install?.status === 'active',
    binding: JSON.stringify([
      install?.releaseId,
      install?.generation,
      install?.status,
      install && [...install.grants].sort(),
      entry?.localBinding,
    ]),
  }
}
let initialAccess: ReturnType<typeof launchAccess> | undefined
const frame = ref<HTMLIFrameElement>()
const surface = ref<HTMLElement>()
let mountNative: ReturnType<typeof appleWindow>
let useFallback = false
const frameRevision = ref(0)
const runtime = ref<RuntimeDescriptor>()
const error = ref('')
const loading = ref(true)
let epoch = 0
let connection: ReturnType<typeof connectRuntime> | undefined
const stalled = ref(false)
watch([error, stalled, runtime], () => {
  const quick = panelFor(windowKey)
  if (quick && (error.value || stalled.value || (runtime.value && !mountNative))) {
    quick.fallback = true
    void quickBridge?.postMessage({ method: 'show' })
  }
}, { flush: 'post' })
const visible = inject(windowVisibleKey, () => true)
let discarded = false
let persistentNavigation = false
let pkg: ApplicationPackage | undefined
let authorizedRuntime: RuntimeDescriptor | undefined
let loadedManifest: ApplicationManifest | undefined
let measured: ReturnType<typeof measureLaunch> | undefined
let deadline: ReturnType<typeof setTimeout> | undefined
let failing = false
const recovery = new LaunchRecovery(applicationResources)
const recoveryNotice = ref('')
const restoreWarning = '只能恢复上次保存的状态，最近未保存的修改可能已丢失。'
let resumed = windowRecovery(props.appId, windowKey)?.restored === true
let params = props.params
const faults = windowFaults()
const paused = ref(false)

function retryWindow() {
  faults.reset()
  paused.value = false
  useFallback = false
  void load(true)
}

// A missed heartbeat alone never destroys an editor. Only confirmed channel
// loss, a replaced document or an explicit restart enters this path.
function recoverFrame() {
  resumed = true
  if (faults.allowRestart() && windowRecovery(props.appId, windowKey)) {
    if (visible()) {
      void load()
      return
    }
    discarded = true
  } else {
    paused.value = true
  }
  epoch++
  clearTimeout(deadline)
  mounting?.abort()
  connection?.close()
  connection = undefined
  runtime.value = undefined
  runningManifests.delete(windowKey)
  stalled.value = false
  loading.value = false
  if (paused.value) {
    updateStage('failed')
    error.value = '此窗口连续异常或无法安全恢复，已暂停自动重开。未保存的修改可能丢失。'
  }
}
async function fail(cause: unknown, generation: number) {
  if (generation !== epoch || failing) {
    return
  }
  failing = true
  recoveryNotice.value = ''
  runningManifests.delete(windowKey)
  clearTimeout(deadline)
  mounting?.abort()
  connection?.close()
  persistentNavigation = false
  const failed = authorizedRuntime
  const rollbackUser = identity.user?.id
  const rollbackToken = identity.token
  if (failed && !failed.localOnly && identity.user && !appCatalog.stale && navigator.onLine && !(window.__TBOX_DESKTOP_KEY__ && stage.value === 'resources')) {
    try {
      let restoredReleaseId: string | undefined
      const recovered = await recovery.recover(failed, {
        current: () => generation === epoch && identity.user?.id === rollbackUser && identity.token === rollbackToken,
        started: () => {
          measured?.trace.record('rollback', { error: cause, stage: stage.value })
          measured?.mark('rollback')
        },
        async rollback(failedReleaseId, releaseId) {
          restoredReleaseId = releaseId
          return (await request<{ data: { status: string } }>(`/applications/${encodeURIComponent(props.appId)}/rollback`, {
            method: 'POST',
            body: JSON.stringify({ failedReleaseId, releaseId }),
          })).data
        },
      })
      if (generation !== epoch) {
        return
      }
      if (recovered) {
        await refreshCatalog({ silent: true })
        if (generation !== epoch || identity.user?.id !== rollbackUser || identity.token !== rollbackToken) {
          return
        }
        const installed = appCatalog.entries.find((entry) => entry.release.appId === failed.appId)?.installation
        if (appCatalog.stale || installed?.status !== 'active' || installed.generation !== failed.generation || installed.releaseId !== restoredReleaseId) {
          throw ErrorCode.INTERNAL_APPLICATION_VERSION_OUT_OF_SYNC()
        }
        measured?.finish('rolled_back', cause)
        failing = false
        void load()
        recoveryNotice.value = '新版启动失败，已恢复上一个可用版本'
        return
      }
    } catch (rollbackError) {
      if (generation !== epoch) {
        return
      }
      measured?.trace.record('rollbackFailed', { error: rollbackError })
      if (rollbackError instanceof Error) {
        cause = rollbackError
      }
    }
  }
  measured?.finish('failed', cause)
  updateStage('failed')
  error.value = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : '应用打开失败'
  loading.value = false
  failing = false
}
async function load(retryResources = false, retriedNative = false) {
  discarded = false
  stalled.value = false
  recoveryNotice.value = resumed ? restoreWarning : ''
  params = resumed ? {} : props.params
  if (resumed) {
    const point = windowRecovery(props.appId, windowKey)?.params
    if (point) {
      try {
        params = parseOpenAppArguments({ appId: props.appId, params: point }).params ?? {}
      } catch {
        params = {}
      }
    }
  }
  clearTimeout(deadline)
  measured?.finish('cancelled')
  measured = measureLaunch(props.appId, instance.start())
  const generation = ++epoch
  initialAccess = undefined
  mountNative = undefined
  frameRevision.value++
  isolated = undefined
  authorizedRuntime = undefined
  loadedManifest = undefined
  pkg = undefined
  failing = false
  mounting?.abort()
  mounting = undefined
  connection?.close()
  runtime.value = undefined
  runningManifests.delete(windowKey)
  loading.value = true
  error.value = ''
  if (launch) {
    launch.resourceProgress.value = undefined
  }
  updateStage('resolving')
  try {
    await settleInitialInstallation(props.appId)
    if (generation !== epoch) {
      return
    }
    initialAccess = launchAccess()
    const next = await descriptor(props.appId)
    if (generation !== epoch) {
      return
    }
    measured.report.releaseId = next.releaseId
    authorizedRuntime = next
    loadedManifest = manifestForRuntime(props.appId, next.releaseId, appCatalog.entries, localApplications.releases)
    pkg = runtimePackage(next)
    if (!pkg && !localFrame && import.meta.env.PROD) {
      throw ErrorCode.INTERNAL_INVALID_APPLICATION_PACKAGE('应用缺少可校验的资源包')
    }
    if (!pkg && !navigator.onLine) {
      throw SdkErrorCode.NETWORK_REQUIRED('当前应用使用在线开发资源。离线使用需要先安装正式构建的应用资源')
    }
    if (import.meta.env.DEV && !pkg) {
      updateStage('loading')
      await checkDevelopmentEntry(props.appId, next.entryUrl)
    }
    updateStage('resources')
    measured.mark('preparing')
    const target = pkg
    const reportProgress = (progress: ResourceProgress) => {
      if (generation === epoch && launch) {
        launch.resourceProgress.value = progress
      }
    }
    if (target && retryResources && window.__TBOX_DESKTOP_KEY__) {
      await applicationResources.prepare(target, reportProgress)
      if (generation !== epoch) {
        return
      }
    }
    const local = target
      ? await applicationResources.open(target, reportProgress, next)
      : { entryUrl: next.entryUrl, origin: next.origin, source: 'development' as const }
    if (generation !== epoch) {
      return
    }
    measured.report.source = local.source
    if (generation === epoch) {
      updateStage('loading')
      if (!localFrame && target) {
        if (!('bundle' in local) || !local.bundle) {
          throw ErrorCode.INTERNAL_INVALID_APPLICATION_PACKAGE()
        }
        isolated = { ...isolatedDocument(bootstrapSource, locationOrigin, allowsExternalMedia(next.appId)), bundle: local.bundle }
      }
      if (props.nativeWindow && localFrame && target && local.source === 'local' && !useFallback) {
        mountNative = appleWindow(local.entryUrl, target.digest)
      }
      runtime.value = { ...next, entryUrl: local.entryUrl, origin: local.origin }
      measured.mark(mountNative ? 'queued' : 'loading')
      if (!mountNative) {
        deadline = setTimeout(() => void fail(ErrorCode.INTERNAL_APPLICATION_RESOURCES_TIMEOUT('应用页面加载超时，请检查应用资源和开发服务后重试'), generation), 30_000)
      }
      if (mountNative) {
        await nextTick()
        if (generation === epoch) {
          await connected(retriedNative)
        }
      }
    }
  } catch (e) {
    await fail(e, generation)
  }
}
async function connected(retriedNative = false) {
  const native = mountNative
  if (!runtime.value || (native ? !surface.value : !frame.value)) {
    return
  }
  // A second load may be a reload (srcdoc loses its referrer) or an
  // unrelated navigation. Never transfer a channel into that document.
  if (mounting && stage.value === 'ready') {
    recoverFrame()
    return
  }
  if (isolated && mounting) {
    await load()
    return
  }
  const generation = epoch
  loading.value = true
  let release: (() => void) | undefined
  let attempt: ReturnType<typeof connectRuntime> | undefined
  mounting?.abort()
  connection?.close()
  const controller = new AbortController()
  mounting = controller
  function connecting() {
    if (generation === epoch && !controller.signal.aborted && loading.value) {
      updateStage('connecting')
      measured?.mark('connecting')
    }
  }
  persistentNavigation = false
  try {
    if (native) {
      release = await acquireNativeStart(nativeHost, controller.signal, visible)
      if (controller.signal.aborted || generation !== epoch) {
        return
      }
      measured?.mark('loading')
    } else {
      connecting()
    }
    const bootstrap = isolated
      ? await mountIsolatedFrame(frame.value!, isolated.proof, runtime.value.entryUrl, isolated.bundle, AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]))
      : undefined
    if (controller.signal.aborted || generation !== epoch) {
      bootstrap?.close()
      return
    }
    if (initialAccess) {
      const current = launchAccess()
      const sameSession = current.user === initialAccess.user && current.token === initialAccess.token
      // Login can replace the provisional device entry while modules are loading.
      // Discard the provisional document and resolve the installed version afresh.
      if (sameSession && initialAccess.baseline && !current.baseline && current.active) {
        bootstrap?.close()
        return load()
      }
      if (!sameSession || current.binding !== initialAccess.binding || current.baseline !== initialAccess.baseline) {
        bootstrap?.close()
        authorizedRuntime = undefined
        throw ErrorCode.INTERNAL_APPLICATION_AUTHORIZATION_EXPIRED('账号或应用权限已改变，请重新打开')
      }
    }
    let container = native ? native(surface.value!) : iframeContainer(frame.value!, runtime.value.origin, bootstrap)
    if (native && !nativeHost && !retriedNative) {
      container = watchFirstContact(container, () => {
        if (generation === epoch && !controller.signal.aborted && connection === attempt) {
          void load(false, true)
        }
      })
    }
    void container.documentCommitted?.then(() => {
      release?.()
      connecting()
    })
    attempt = connectRuntime(container, runtime.value, params, windowKey, {
      initializeStorage: props.initializeStorage,
      trace: measured?.trace,
      onInvalidated(cause, reason) {
        if (generation !== epoch || connection !== attempt) {
          return
        }
        if (reason === 'lost' && !loading.value) {
          measured?.trace.record('invalidated', { error: cause })
          recoverFrame()
          return
        }
        if (reason === 'lost' && native && !useFallback) {
          useFallback = true
          void load()
          return
        }
        epoch++
        clearTimeout(deadline)
        runtime.value = undefined
        runningManifests.delete(windowKey)
        measured?.trace.record('invalidated', { error: cause })
        measured?.finish('cancelled')
        updateStage('failed')
        error.value = cause.message
        loading.value = false
      },
      observer: {
        independent: !!panelFor(windowKey),
        visible,
        budget: native ? (nativeHost ? 1 : 2) : 3,
        discarded() {
          if (connection !== attempt || generation !== epoch) {
            return
          }
          epoch++
          discarded = true
          mounting?.abort()
          connection?.close()
          connection = undefined
          runtime.value = undefined
          isolated = undefined
          runningManifests.delete(windowKey)
        },
        stalled(value) {
          if (generation === epoch && connection === attempt) {
            stalled.value = value
          }
        },
      },
    })
    connection = attempt
    const client = await attempt.promise
    if (generation === epoch && connection === attempt) {
      persistentNavigation = client.persistentNavigation
      if (launch) {
        launch.appNavigation.value = client.appNavigation
      }
      loading.value = false
      clearTimeout(deadline)
      const active = runtime.value
      if (pkg && active && !active.localOnly) {
        applicationResources.healthy(active.subject, pkg, active.generation)
      }
      measured?.finish('ready')
      if (loadedManifest) {
        runningManifests.set(windowKey, loadedManifest)
      }
      resumed = false
      updateStage('ready')
    }
  } catch (e) {
    // A second iframe load replaces the channel without changing the runtime epoch.
    // Its predecessor's rejected handshake must not hide the newly connected frame.
    if (!controller.signal.aborted && generation === epoch && (!attempt || connection === attempt)) {
      if (native && !useFallback && authorizedRuntime) {
        useFallback = true
        return load()
      }
      await fail(e, generation)
    }
  } finally {
    release?.()
  }
}
watch(visible, (shown) => {
  if (shown && discarded) {
    void load()
  }
})
watch(
  () => [props.appId, props.openRevision],
  (next, old) => {
    if (old) {
      if (paused.value) {
        return
      }
      resumed = false
    }
    const notifyRunningApp = persistentNavigation || props.persistentNavigation || props.params.incomingShare === '1'
    if (notifyRunningApp && next[0] === old?.[0] && connection && runtime.value && !error.value) {
      void connection.promise.then((client) => client.navigate({ ...props.params })).catch(() => {})
    } else {
      void load()
    }
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  runningManifests.delete(windowKey)
  clearTimeout(deadline)
  measured?.finish('cancelled')
  epoch++
  mounting?.abort()
  connection?.close()
})
async function repairAndLoad() {
  const trace = instance.capture()
  const target = pkg
  const shipped = nativeHost && target && localApplications.releases.some((release) => release.appId === target.appId && release.runtime.type === 'web' && release.runtime.integrity === `sha256-${target.digest}`)
  if (!navigator.onLine && !shipped) {
    trace.record('repairFailed', { error: SdkErrorCode.NETWORK_REQUIRED() })
    error.value = '资源修复需要联网，请连接网络后重试'
    return
  }
  if (!target) {
    return load()
  }
  const started = ++epoch
  clearTimeout(deadline)
  mounting?.abort()
  mounting = undefined
  connection?.close()
  runtime.value = undefined
  runningManifests.delete(windowKey)
  loading.value = true
  error.value = ''
  updateStage('resources')
  try {
    trace.record('repair')
    await applicationResources.repair(target, authorizedRuntime)
    if (started === epoch) {
      trace.record('repaired')
      await load()
    }
  } catch (cause) {
    if (started !== epoch) {
      return
    }
    trace.record('repairFailed', { error: cause })
    error.value = cause instanceof Error ? cause.message : '资源修复失败'
    loading.value = false
    updateStage('failed')
  }
}
</script>

<template>
  <section class="web-application" :aria-busy="loading">
    <ApplicationLaunch
      v-if="!launch && application"
      :application="application"
      :stage="stage"
    />
    <div
      v-if="error"
      class="runtime-error"
      role="alert"
    >
      <button
        class="icon-button runtime-error-back"
        aria-label="返回"
        @click="backFromApplication"
      ><AppIcon name="left" :size="21" /></button>
      <p>{{ error }}</p>
      <button class="button button-secondary" @click="retryWindow">重新打开</button>
      <button
        v-if="pkg && !paused"
        class="button button-secondary"
        @click="repairAndLoad"
      >修复资源</button>
    </div>
    <div
      v-if="runtime && !error && mountNative"
      ref="surface"
      class="native-surface"
      :aria-hidden="loading || stalled"
    />
    <iframe
      v-else-if="runtime && !error"
      ref="frame"
      :key="`${runtime.appId}:${frameRevision}`"
      :srcdoc="isolated?.html"
      :src="isolated ? undefined : `${runtime.entryUrl}#tbox-host=${encodeURIComponent(locationOrigin)}${localFrame ? '&tbox-local=1' : ''}`"
      :title="application?.name || appId"
      :class="{ 'runtime-frame--loading': loading }"
      :aria-hidden="loading"
      :inert="loading || stalled"
      :sandbox="isolated ? APPLICATION_FRAME_SANDBOX : LOCAL_FRAME_SANDBOX"
      :referrerpolicy="isolated ? 'origin' : 'strict-origin-when-cross-origin'"
      :allow="applicationFramePolicy(appId)"
      @load="connected()"
    />
    <div
      v-if="stalled && !loading && !error"
      class="runtime-stalled"
      role="alert"
    >
      <strong>{{ application?.name || '应用' }} 暂无响应</strong>
      <p>可以继续等待，或重新打开此窗口。重新打开会丢失尚未保存的修改。</p>
      <button class="button button-primary" @click="recoverFrame">重新打开此窗口</button>
    </div>
    <div
      v-if="recoveryNotice && !loading && !error && !stalled"
      class="runtime-recovery"
      role="status"
    >
      <span>{{ recoveryNotice }}</span>
      <button
        class="icon-button"
        aria-label="关闭恢复提示"
        @click="recoveryNotice = ''"
      ><AppIcon name="close" :size="16" /></button>
    </div>
  </section>
</template>

<style scoped>
.web-application {
  flex: 1;
  min-height: 0;
  position: relative;
  display: flex;
  flex-direction: column;
}
.native-surface,
iframe {
  border: 0;
  width: 100%;
  flex: 1;
  min-height: 0;
  background: #f5f7fa;
}
.runtime-frame--loading {
  visibility: hidden;
  pointer-events: none;
}
.runtime-error {
  position: relative;
  padding: 24px;
  text-align: center;
}
.runtime-error-back {
  position: absolute;
  left: 0;
  top: 0;
}
.runtime-stalled {
  position: absolute;
  inset: 0;
  display: grid;
  justify-items: center;
  align-content: safe center;
  gap: 12px;
  padding: 20px;
  text-align: center;
  background: var(--surface, #fff);
  overflow: auto;
}
.runtime-stalled p {
  max-width: 30em;
  margin: 0;
  color: var(--muted);
}
.runtime-recovery {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  position: absolute;
  left: 16px;
  right: 16px;
  bottom: max(16px, env(safe-area-inset-bottom));
  margin: 0;
  padding: 12px;
  border-radius: 12px;
  background: #edf7f3;
  color: #286751;
  text-align: center;
  font-size: 12px;
}
/* Give the notice its own space above the native view. A floating notice
   would cut through its dialogs and obscure their primary actions. */
.native-surface + .runtime-recovery {
  position: static;
  order: -1;
  flex: none;
  margin: 6px 10px;
  padding: 3px 6px 3px 12px;
  text-align: left;
}
</style>
