/** Server-only, invocation-scoped capabilities; no identity, credentials or database exposed. */
export interface CreativeServices {
  text(input: { content: ({ type: 'input_text', text: string } | { type: 'input_image', detail: 'auto', image_url: string })[], instructions: string, supportsVision: boolean }, signal: AbortSignal): Promise<string>
  original(id: string): Promise<{ file: { mimeType: string }, base64: string }>
  readAuthorized(id: string, authorize: () => Promise<void>): Promise<Buffer>
  download(url: string, signal: AbortSignal): Promise<Buffer>
  normalize(bytes: Buffer, size: number, format: 'png' | 'webp'): Promise<Buffer>
  upload(name: string, bytes: Buffer): Promise<{ id: string }>
  image(prompt: string, resourceIds: string[], signal: AbortSignal): Promise<string>
  failure(error: unknown): Error
  invalid(message: string): Error
  imageRequired(): Error
}
