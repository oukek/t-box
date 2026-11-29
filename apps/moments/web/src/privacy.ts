import type { Content, Envelope } from '@t-box/moments-contracts'
import { MomentsError } from '@t-box/moments-contracts'

function encode(bytes: Uint8Array) {
  let binary = ''
  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }
  return btoa(binary)
}
function decode(base64: string) {
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
}
async function derive(password: string, salt: Uint8Array<ArrayBuffer>) {
  const material = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveKey'],
  )
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}
export async function seal(
  id: string,
  content: Content,
  password: string,
): Promise<Envelope> {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await derive(password, salt)
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(id) },
    key,
    new TextEncoder().encode(JSON.stringify(content)),
  )
  return {
    salt: encode(salt),
    iv: encode(iv),
    cipher: encode(new Uint8Array(cipher)),
  }
}
export async function openBox(
  id: string,
  box: Envelope,
  password: string,
): Promise<Content> {
  try {
    const key = await derive(password, decode(box.salt))
    const bytes = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: decode(box.iv),
        additionalData: new TextEncoder().encode(id),
      },
      key,
      decode(box.cipher),
    )
    return JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    throw MomentsError.MOMENTS_INVALID('口令不正确，或内容已损坏')
  }
}
