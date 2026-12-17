import type {
  ApplicationFile,
  ApplicationFileContent,
  FilePickOptions,
} from '@t-box/app-contracts'
import type { TransferProgress } from '../tasks/transfer'
import {
  APPLICATION_FILE_MAX_BYTES,
  APPLICATION_FILE_MAX_COUNT,
} from '@t-box/app-contracts'
import { SdkErrorCode } from '@t-box/app-sdk'
import { pickerOptions, validateLocalSelection } from '@t-box/app-sdk/browser-picker'
import { request } from '../network'

import { selectLocalFiles } from './fileSelection'

export async function chooseApplicationFiles(input: FilePickOptions & { browserSelection?: File[] }, signal?: AbortSignal) {
  const { browserSelection, ...options } = input
  const normalized = pickerOptions(options)
  if (browserSelection !== undefined && (!Array.isArray(browserSelection) || browserSelection.length > APPLICATION_FILE_MAX_COUNT || browserSelection.some((file) => !(file instanceof File)))) {
    throw SdkErrorCode.INVALID_ARGUMENTS('无效的文件选择结果')
  }
  signal?.throwIfAborted()
  const files = browserSelection ? validateLocalSelection(browserSelection, normalized) : await selectLocalFiles(normalized, signal, true)
  if (files.length > APPLICATION_FILE_MAX_COUNT || files.some((file) => !file.size || file.size > APPLICATION_FILE_MAX_BYTES)) {
    throw SdkErrorCode.FILE_SIZE('每次最多 10 个文件，每个文件需为 1 字节至 10 MB')
  }
  return files
}
export async function uploadApplicationFile(
  appId: string,
  file: File,
  signal?: AbortSignal,
  progress?: TransferProgress,
  key?: string,
) {
  if (!file.size || file.size > APPLICATION_FILE_MAX_BYTES) {
    throw SdkErrorCode.FILE_SIZE()
  }
  return (
    await request<{ data: ApplicationFile }>(
      `/applications/${encodeURIComponent(appId)}/files`,
      {
        method: 'POST',
        body: file,
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-File-Name': encodeURIComponent(file.name),
          ...(key ? { 'Idempotency-Key': key } : {}),
        },
        signal,
        progress,
        timeoutMs: 60000,
      },
    )
  ).data
}
export async function readApplicationFile(
  appId: string,
  id: unknown,
  signal?: AbortSignal,
  progress?: TransferProgress,
) {
  if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id)) {
    throw SdkErrorCode.INVALID_ARGUMENTS('文件标识无效')
  }
  return (
    await request<{ data: ApplicationFileContent }>(
      `/applications/${encodeURIComponent(appId)}/files/${encodeURIComponent(id)}`,
      { signal, progress, timeoutMs: 60000 },
    )
  ).data
}
export function decodeApplicationFile(args: Record<string, unknown>) {
  if (
    Object.keys(args).some((key) => !['name', 'base64'].includes(key)) ||
    typeof args.name !== 'string' ||
    !args.name.trim() ||
    args.name.length > 200 ||
    typeof args.base64 !== 'string' ||
    args.base64.length > Math.ceil(APPLICATION_FILE_MAX_BYTES / 3) * 4 ||
    !/^(?:[a-z0-9+/]{4})*(?:[a-z0-9+/]{2}==|[a-z0-9+/]{3}=)?$/i.test(
      args.base64,
    )
  ) {
    throw SdkErrorCode.INVALID_ARGUMENTS('文件参数无效')
  }
  const binary = atob(args.base64)
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0))
  return new File([bytes], args.name, { type: 'application/octet-stream' })
}

export function privateFileScope(value: unknown) {
  const scope = value as { type?: unknown, id?: unknown } | null
  if (!scope || typeof scope !== 'object' || Array.isArray(scope) || Object.keys(scope).some((key) => !['type', 'id'].includes(key)) || typeof scope.type !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(scope.type) || typeof scope.id !== 'string' || !/^[\w-]{1,80}$/.test(scope.id)) {
    throw SdkErrorCode.INVALID_ARGUMENTS('私有文件范围无效')
  }
  return { type: scope.type, id: scope.id }
}
export async function uploadPrivateApplicationFile(appId: string, scope: { type: string, id: string }, file: File, signal?: AbortSignal) {
  if (!file.size || file.size > APPLICATION_FILE_MAX_BYTES) {
    throw SdkErrorCode.FILE_SIZE()
  }
  return (await request<{ data: ApplicationFile }>(`/applications/${encodeURIComponent(appId)}/private-files`, { method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name), 'X-File-Scope': encodeURIComponent(JSON.stringify(scope)) }, signal, timeoutMs: 60000 })).data
}
export async function readPrivateApplicationFile(appId: string, id: unknown, original: unknown, signal?: AbortSignal) {
  if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id) || typeof original !== 'boolean') {
    throw SdkErrorCode.INVALID_ARGUMENTS('私有文件参数无效')
  }
  return (await request<{ data: ApplicationFileContent }>(`/applications/${encodeURIComponent(appId)}/private-files/${encodeURIComponent(id)}?original=${original ? '1' : '0'}`, { signal, timeoutMs: 60000 })).data
}
