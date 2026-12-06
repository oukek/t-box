import { NativeFilePicker } from '@t-box/capacitor-file-picker'

export async function exportNativeFile(file: File, action: 'save' | 'share') {
  const bytes = new Uint8Array(await file.arrayBuffer())
  const chunks: string[] = []
  for (let start = 0; start < bytes.length; start += 32768) {
    chunks.push(String.fromCharCode(...bytes.subarray(start, start + 32768)))
  }
  const args = { name: file.name, base64: btoa(chunks.join('')), action }
  if (window.__TBOX_DESKTOP_KEY__) {
    const { invoke } = await import('@tauri-apps/api/core')
    return invoke<boolean>('export_file', { key: window.__TBOX_DESKTOP_KEY__, ...args })
  }
  return (await NativeFilePicker.exportFile(args)).done
}
