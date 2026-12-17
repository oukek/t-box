import { Capacitor } from '@capacitor/core'

export function isNativeIos(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'ios'
}

export function hasDevicePermissionCenter(): boolean {
  return !Capacitor.isNativePlatform() || isNativeIos() || !!window.__TBOX_DESKTOP_KEY__
}
