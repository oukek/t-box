/** App-visible file metadata; contains no host credentials, filesystem path or public URL. */
export interface ApplicationFile {
  id: string
  name: string
  mimeType: string
  size: number
  source: 'uploaded' | 'generated'
  createdAt: string
}
export interface ApplicationFileContent {
  file: ApplicationFile
  base64: string
}
export type FilePickerSource = 'photos' | 'camera' | 'files'
export interface FilePickOptions {
  source?: 'photos' | 'files'
  sources?: FilePickerSource[]
  accept?: string
  multiple?: boolean
}
export const APPLICATION_FILE_MAX_BYTES = 10 * 1024 * 1024
export const APPLICATION_FILE_MAX_COUNT = 10

/** Domain-scoped private files; scope IDs never grant access by themselves. */
export interface PrivateFileScope { type: string, id: string }
