import type { PlannedReminder } from './planner'

export interface DesktopReminderDevice {
  permission(request?: boolean): Promise<'granted' | 'denied' | 'prompt'>
  pending(): Promise<number[]>
  cancel(ids: number[]): Promise<void>
  schedule(items: PlannedReminder[], owner: string, clockOffset: number): Promise<void>
}

let desktopReminderDevice: DesktopReminderDevice | undefined

export function getDesktopReminderDevice() {
  return desktopReminderDevice
}

export function configureDesktopReminderDevice(device: DesktopReminderDevice) {
  desktopReminderDevice = device
}
