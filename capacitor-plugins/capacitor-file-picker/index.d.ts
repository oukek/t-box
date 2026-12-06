export interface SelectedFile { id: string, name: string, type: string, size: number }
export declare const NativeFilePicker: {
  takeShare(options?: { acknowledge: string }): Promise<{ share?: { id: string, text: string, files: { name: string, type?: string, data: string }[] } }>
  exportFile(options: { name: string, base64: string, action: 'save' | 'share' }): Promise<{ done: boolean }>
  pick(options: { session: string, accept: string, multiple: boolean, source?: 'photos' | 'files', sources?: ('photos' | 'files' | 'camera')[], limit: number, maxBytes: number }): Promise<{ files: SelectedFile[] }>
  read(options: { session: string, id: string, offset: number }): Promise<{ base64: string }>
  release(options: { session: string }): Promise<void>
}
