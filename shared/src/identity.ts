export interface AppUser {
  id: string
  username: string
  nickname: string
  avatarUrl?: string
  createdAt: string
}

export interface WechatLoginConfiguration {
  enabled: boolean
  appId: string
  frontendUrl: string
  hasAppSecret: boolean
  revision: number
}

export interface WechatLoginFlow {
  binding?: boolean
  id: string
  kind: 'login' | 'qr' | 'scan'
  state?: string
  authorizationUrl?: string
  qrUrl?: string
  expiresAt: string
}

export interface WechatLoginResult {
  accountChoice?: AccountChoice
  bindingChanges?: string[]
  binding?: boolean
  status: 'pending' | 'exchanging' | 'scanned' | 'complete' | 'cancelled' | 'failed' | 'expired'
  kind: WechatLoginFlow['kind']
  user?: AppUser
  session?: UserSession
  device?: string
  requiresProfileAuthorization?: boolean
}
export interface UserSession {
  token: string
  user: AppUser
}

export interface AccountChoice {
  accounts: AppUser[]
  selectedUserId: string
}
export interface AccountSelection extends AccountChoice {
  ticket: string
}
export interface AccountBindingPreview extends AccountSelection {
  changes: string[]
}
export type PhoneLoginResult = UserSession | { selection: AccountSelection }
export interface PhoneBindingResult { binding: AccountBindingPreview }
