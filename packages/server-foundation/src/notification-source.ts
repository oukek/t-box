export interface ReminderCandidate {
  key: string
  title: string
  body: string
  at: string
  destination: { appId: string, params: Record<string, string> }
}
export interface NotificationSource {
  appId: string
  available?(userId: string, params: Record<string, string>): Promise<boolean>
  reminders(userId: string, since: number): Promise<ReminderCandidate[]>
}
