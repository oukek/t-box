import type { CapabilityStatus, DeviceCapability, FilePickerSource } from '@t-box/app-contracts'
import type { DeviceCall } from './host'
import { SdkErrorCode } from '@t-box/app-sdk'
import { NativeFilePicker } from '@t-box/capacitor-file-picker'
import { hasNativeFilePicker, localFileSources } from '../app-runtime/fileSelection'
import { readCameraPermission } from './camera-permission'
import { capabilityStatus, offersDownload } from './capabilityStatus'
import { requestDeviceConsent } from './consent'
import { whileGranted } from './permissionRequests'
import { parseDeviceCapability } from './validation'

export async function accessCapability(input: DeviceCall, scope: string, args: Record<string, unknown>, installed: readonly DeviceCapability[], adapter: NonNullable<DeviceCall['adapter']>): Promise<CapabilityStatus> {
  const { action, capability } = args
  if (Object.keys(args).some((key) => key !== 'action' && key !== 'capability') ||
    typeof action !== 'string' || !['get', 'request', 'settings', 'revoke'].includes(action)) {
    throw SdkErrorCode.INVALID_ARGUMENTS()
  }
  const current = () => {
    input.assertCurrent()
    input.signal.throwIfAborted()
    if (action === 'request' || action === 'settings') {
      input.assertForeground?.()
    }
  }
  current()
  if (capability === 'camera' || capability === 'photos' || capability === 'files') {
    const sources: FilePickerSource[] = await localFileSources()
    const supported = sources.includes(capability)
    let systemPermission = supported && capability === 'camera' && hasNativeFilePicker() ? await readCameraPermission() : undefined
    current()
    if (action === 'settings' || (action === 'revoke' && capability === 'camera' && supported)) {
      input.assertForeground?.()
      input.openSettings?.()
    } else if (action === 'request' && supported && capability === 'camera' && systemPermission === 'prompt') {
      try {
        systemPermission = (await NativeFilePicker.requestCameraPermission()).status
      } catch {
        // Older hosts prompt on actual selection.
      }
      current()
      input.changed?.()
    }
    const status = capabilityStatus({ capability, supported, systemPermission, declared: true, installationGranted: true, authorized: null, foreground: input.foreground?.() ?? true })
    if (status.fallback === 'files' && !sources.includes('files')) {
      delete status.fallback
    }
    return status
  }
  const key = parseDeviceCapability(capability)
  const declared = (input.policy?.declared ?? installed).includes(key)
  const installationGranted = installed.includes(key)
  if (action === 'revoke') {
    await adapter.changeGrant(scope, [key], false, current)
  }
  const supported = (await adapter.supported()).includes(key)
  const read = async () => {
    const systemPermission = supported && installationGranted ? await adapter.systemPermission?.(key) : undefined
    const authorized = installationGranted && (await adapter.grants(scope)).includes(key)
    current()
    const result = capabilityStatus({ capability: key, supported, declared, installationGranted, authorized, systemPermission, foreground: input.foreground?.() ?? true })
    if (result.reason === 'unsupported' && offersDownload(adapter.platform(), key)) {
      result.fallback = 'native-download'
    }
    return result
  }
  const status = await read()
  if (action === 'settings') {
    input.openSettings?.()
  }
  if (action !== 'request' || status.reason !== 'consent') {
    return status
  }
  return whileGranted(scope, [key], input.signal, async (signal) => {
    const allowed = await (input.consent ?? requestDeviceConsent)(input.name, [key], signal)
    const check = () => {
      current()
      signal.throwIfAborted()
    }
    check()
    if (!allowed) {
      return { ...status, reason: 'denied' as const }
    }
    await adapter.changeGrant(scope, [key], true, check)
    return read()
  })
}
