export interface SelectedFile { id: string, name: string, type: string, size: number }
export type CameraPermission = 'prompt' | 'granted' | 'denied' | 'restricted'
export declare const NativeFilePicker: {
  addListener(event: 'shareCheck', callback: () => void): Promise<{ remove(): Promise<void> }>
  takeShare(options?: { acknowledge: string }): Promise<{ share?: { id: string, expiresAt?: number, text: string, files: { name: string, type?: string, data: string }[] } }>
  exportFile(options: { name: string, base64: string, action: 'save' | 'share', session?: string }): Promise<{ done: boolean }>
  cancelExport(options: { session: string }): Promise<void>
  sources(): Promise<{ sources: ('photos' | 'files' | 'camera')[] }>
  requestCameraPermission(): Promise<{ status: CameraPermission }>
  cameraPermission(): Promise<{ status: CameraPermission }>
  pick(options: { session: string, accept: string, multiple: boolean, source?: 'photos' | 'files', sources?: ('photos' | 'files' | 'camera')[], limit: number, maxBytes: number }): Promise<{ files: SelectedFile[] }>
  read(options: { session: string, id: string, offset: number }): Promise<{ base64: string }>
  release(options: { session: string }): Promise<void>
}
