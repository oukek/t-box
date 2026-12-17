import { NativeFilePicker } from '@t-box/capacitor-file-picker'

export async function exportNativeFile(file: File, action: 'save' | 'share', signal: AbortSignal) {
  signal.throwIfAborted()
  const bytes = new Uint8Array(await file.arrayBuffer())
  signal.throwIfAborted()
  const chunks: string[] = []
  for (let start = 0; start < bytes.length; start += 32768) {
    chunks.push(String.fromCharCode(...bytes.subarray(start, start + 32768)))
  }
  const session = crypto.randomUUID()
  const args = { name: file.name, base64: btoa(chunks.join('')), action, session }
  const key = window.__TBOX_DESKTOP_KEY__
  const desktop = key ? await import('@tauri-apps/api/core') : undefined
  signal.throwIfAborted()
  const cancel = () => {
    const result = desktop ? desktop.invoke('cancel_file_export', { key, session }) : NativeFilePicker.cancelExport({ session })
    void result.catch(() => {}) // Older shells finish their panels through the system callback.
  }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    return desktop ? await desktop.invoke<boolean>('export_file', { key, ...args }) : (await NativeFilePicker.exportFile(args)).done
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}
