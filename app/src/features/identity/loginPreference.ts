export function preferredLogin(environment: { nativePlatform?: string, pwa: boolean, wechat: boolean }): 'phone' | 'wechat' {
  if (environment.wechat) {
    return 'wechat'
  }
  return environment.nativePlatform === 'ios' || environment.pwa ? 'phone' : 'wechat'
}

export function availableLogin(preferred: 'phone' | 'wechat', enabled: { phone: boolean, wechat: boolean }): 'phone' | 'wechat' | null {
  if (enabled[preferred]) {
    return preferred
  }
  if (enabled.phone) {
    return 'phone'
  }
  return enabled.wechat ? 'wechat' : null
}
