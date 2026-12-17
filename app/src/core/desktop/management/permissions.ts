import { deviceCapabilities, deviceCapabilityLabels } from '@t-box/app-contracts'

const purposes = new Map([
  ['storage', '本机记录'],
  ['api.request', '应用数据'],
  ['files', '文件读写'],
  ['files.private', '私有附件'],
  ['resources.bindings', '资源关联'],
  ['device.reminders', '设备提醒'],
  ['profile.read', '昵称'],
  ...deviceCapabilities.map((key): [string, string] => ['device.' + key, deviceCapabilityLabels[key]]),
])

/** Installation grants describe access to services, independent of device consent. */
export function grantSummary(appId: string, grants: readonly string[]) {
  const labels = grants.map((grant) => {
    if (grant.startsWith('events.')) {
      return '应用事件'
    }
    if (grant.startsWith(appId + '.')) {
      return '应用内数据与功能'
    }
    return purposes.get(grant) ?? grant
  })
  return [...new Set(labels)].join('、')
}
