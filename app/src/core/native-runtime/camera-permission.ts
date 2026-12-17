import { NativeFilePicker } from '@t-box/capacitor-file-picker'
import { ref } from 'vue'
import { loadNativeDevice } from './adapter'

export const cameraPermissionHelp = ref(false)

export async function readCameraPermission() {
  try {
    return (await NativeFilePicker.cameraPermission()).status
  } catch {
    // Older iOS builds do not expose camera status to the host.
    return undefined
  }
}

export function useCameraSettings() {
  const opening = ref(false)
  const settingsError = ref('')
  async function openSettings() {
    if (opening.value) {
      return false
    }
    opening.value = true
    settingsError.value = ''
    try {
      const { opened } = await (await loadNativeDevice()).DeviceRuntime.openAppSettings()
      if (opened) {
        return true
      }
    } catch {
      // Older iOS builds may require navigating to Settings manually.
    } finally {
      opening.value = false
    }
    settingsError.value = '无法直接打开设置。请在 iOS 设置中找到「方舟」，查看系统权限。'
    return false
  }
  return { opening, settingsError, openSettings }
}
