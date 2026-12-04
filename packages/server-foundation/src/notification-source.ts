export interface ReminderCandidate {
  key: string
  title: string
  body: string
  at: string
  destination: { appId: string, params: Record<string, string> }
}
export interface NotificationSource {
  appId: string
  reminders(userId: string, since: number): Promise<ReminderCandidate[]>
}
