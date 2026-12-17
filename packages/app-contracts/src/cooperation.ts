import { validFileReceiverTypes } from './file-receivers.js'

export interface ApplicationReceivers {
  fileTypes?: string[]
  /** Exact HTTP(S) hostnames, or a single "*" for all web links. */
  linkHosts?: string[]
  actions?: string[]
}

export interface SharedAction {
  id: string
  params: Record<string, string>
}

export type OpenWithInput = { file: File } | { url: string } | { action: SharedAction }

export function validSharedActionId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z][a-z0-9_-]{0,63}$/.test(value)
}

function validList(value: unknown, accepts: (item: string) => boolean) {
  return Array.isArray(value) && value.length > 0 && value.length <= 32 && new Set(value).size === value.length &&
    value.every((item) => typeof item === 'string' && accepts(item))
}

export function validReceivers(value: unknown): value is ApplicationReceivers {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const keys = Object.keys(value)
  const { fileTypes, linkHosts, actions } = value as ApplicationReceivers
  return keys.length > 0 && keys.every((key) => {
    if (key === 'fileTypes') {
      return validFileReceiverTypes(fileTypes)
    }
    if (key === 'actions') {
      return validList(actions, validSharedActionId)
    }
    return key === 'linkHosts' && validList(linkHosts, (host) => host === '*'
      ? linkHosts?.length === 1
      : host.length <= 253 && host.split('.').every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part)))
  })
}

export function receiversGranted(value: ApplicationReceivers, permissions: readonly string[]) {
  return (!value.actions || permissions.includes('shares.receive.actions')) &&
    (!value.linkHosts || permissions.includes('shares.receive.links')) &&
    (!value.fileTypes || permissions.includes('shares.receive.files') || permissions.includes('shares.receive.images'))
}
