type Device = Pick<Navigator, 'userAgent' | 'platform' | 'maxTouchPoints'>

/** Hardware hints for Web/PWA. Layout, pointer type and window width are independent. */
export function browserDevice(device: Device) {
  const ua = device.userAgent
  if (/iPad/i.test(ua) || (device.platform === 'MacIntel' && device.maxTouchPoints > 1 && !/iPhone|iPod/i.test(ua))) {
    return { audience: 'ios', ipad: true, phone: false } as const
  }
  if (/iPhone|iPod/i.test(ua)) {
    return { audience: 'ios', ipad: false, phone: /iPhone/i.test(ua) } as const
  }
  if (/Android/i.test(ua)) {
    return { audience: 'android', ipad: false, phone: /Mobile/i.test(ua) } as const
  }
  return { audience: 'desktop', ipad: false, phone: false } as const
}
