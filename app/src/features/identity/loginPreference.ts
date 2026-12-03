export function preferredLogin(environment: { nativePlatform?: string, pwa: boolean, wechat: boolean }): 'phone' | 'wechat' {
  if (environment.wechat) {
    return 'wechat'
  }
  return environment.nativePlatform === 'ios' || environment.pwa ? 'phone' : 'wechat'
}
