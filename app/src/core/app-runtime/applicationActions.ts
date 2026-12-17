import type { ApplicationContext, CrossApplicationAction } from '@t-box/app-contracts'
import { CALL_APPLICATION_ACTIONS_PERMISSION, validId } from '@t-box/app-contracts'
import { SdkErrorCode } from '@t-box/app-sdk'
import { requestCrossApplicationConsent } from '../native-runtime/consent'
import { request } from '../network'
import { appCatalog } from './catalog'

type ActionBinding = CrossApplicationAction & Pick<ApplicationContext, 'releaseId' | 'generation'>

export async function callApplicationAction(context: ApplicationContext, method: 'actions.list' | 'actions.call', input: Record<string, unknown>, signal: AbortSignal, assertCurrent: () => void) {
  if (!context.permissions.includes(CALL_APPLICATION_ACTIONS_PERMISSION)) {
    throw SdkErrorCode.CAPABILITY_UNAVAILABLE('此应用未获准调用其他应用的动作', 403)
  }
  const { appId, releaseId, generation } = context
  const path = `/app-actions/${appId}`
  const load = async () => {
    const query = new URLSearchParams({ releaseId, generation: String(generation) })
    return (await request<{ data: ActionBinding[] }>(`${path}?${query}`, { signal })).data
  }
  if (method === 'actions.list') {
    if (Object.keys(input).length) {
      throw SdkErrorCode.INVALID_ARGUMENTS()
    }
    return (await load()).map(({ appId, appName, id, title, description, inputSchema, version, effect }) => ({ appId, appName, id, title, description, inputSchema, version, effect }))
  }
  if (Object.keys(input).some((key) => !['appId', 'actionId', 'version', 'arguments', 'idempotencyKey'].includes(key)) || !validId(input.appId) || input.appId === appId || !validId(input.actionId) || !Number.isSafeInteger(input.version) || !input.arguments || typeof input.arguments !== 'object' || Array.isArray(input.arguments)) {
    throw SdkErrorCode.INVALID_ARGUMENTS('应用动作参数无效')
  }
  let payload: string
  try {
    payload = JSON.stringify(input.arguments)
  } catch {
    throw SdkErrorCode.INVALID_ARGUMENTS('应用动作参数必须是 JSON 对象')
  }
  if (new TextEncoder().encode(payload).byteLength > 60000) {
    throw SdkErrorCode.INVALID_ARGUMENTS('应用动作参数过大')
  }
  if (!payload?.startsWith('{')) {
    throw SdkErrorCode.INVALID_ARGUMENTS('应用动作参数必须是 JSON 对象')
  }
  const action = (await load()).find((item) => item.appId === input.appId && item.id === input.actionId && item.version === input.version)
  assertCurrent()
  signal.throwIfAborted()
  if (!action) {
    throw SdkErrorCode.CAPABILITY_UNAVAILABLE('接收应用未开放此动作，或安装授权已变化')
  }
  const writes = action.effect === 'write'
  const key = input.idempotencyKey
  if (writes && (typeof key !== 'string' || !/^[\w-]{8,80}$/.test(key))) {
    throw SdkErrorCode.INVALID_ARGUMENTS('写入动作需要有效的操作标识')
  }
  const entry = appCatalog.entries.find(({ release }) => release.appId === appId)
  const sourceName = (entry?.installedRelease ?? entry?.release)?.manifest.name ?? appId
  if (!await requestCrossApplicationConsent(sourceName, action.appName, action.title, payload, signal, writes ? action.inputSchema : undefined)) {
    throw SdkErrorCode.REQUEST_CANCELLED()
  }
  assertCurrent()
  signal.throwIfAborted()
  const { data } = await request<{ data: unknown }>(path, {
    method: 'POST',
    ...(writes && typeof key === 'string' ? { headers: { 'Idempotency-Key': key } } : {}),
    body: JSON.stringify({ appId: action.appId, actionId: action.id, version: action.version, arguments: JSON.parse(payload), ...(writes ? { sourceSubject: context.subject } : {}), sourceReleaseId: releaseId, sourceGeneration: generation, releaseId: action.releaseId, generation: action.generation }),
    signal,
  })
  assertCurrent()
  signal.throwIfAborted()
  return data
}
