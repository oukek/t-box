import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { test } from 'node:test'
import { decodeDesktopFiles } from '../src/core/app-runtime/desktopFilePicker'

function packet(name: string, content: string) {
  const bytes = Buffer.from(content)
  const metadata = Buffer.from(JSON.stringify({ name, size: bytes.length, type: 'text/plain' }))
  const length = Buffer.alloc(4)
  length.writeUInt32LE(metadata.length)
  return Buffer.concat([length, metadata, bytes])
}

test('Mac file selection handles multiple files, cancellation and incomplete responses without disclosing paths', async () => {
  const bytes = Buffer.concat([packet('账单.txt', '测试'), packet('next.txt', 'ok')])
  const files = decodeDesktopFiles(Uint8Array.from(bytes).buffer)
  assert.deepEqual(files.map((file) => file.name), ['账单.txt', 'next.txt'])
  assert.deepEqual(await Promise.all(files.map((file) => file.text())), ['测试', 'ok'])
  assert.deepEqual(decodeDesktopFiles(new ArrayBuffer(0)), [])
  assert.throws(() => decodeDesktopFiles(Uint8Array.from(bytes.subarray(0, -1)).buffer))
  assert.throws(() => decodeDesktopFiles(Uint8Array.from(packet('/tmp/private.txt', 'a')).buffer))
})
