import type { Note } from '@t-box/moments-contracts'
import { MomentsError } from '@t-box/moments-contracts'

async function image(url: string) {
  const img = new Image()
  img.src = url
  await img.decode()
  return img
}
export async function preparePhoto(file: File) {
  const url = URL.createObjectURL(file)
  try {
    const img = await image(url)
    const canvas = document.createElement('canvas')
    const ratio = Math.min(1, 960 / Math.max(img.width, img.height))
    canvas.width = Math.max(1, Math.round(img.width * ratio))
    canvas.height = Math.max(1, Math.round(img.height * ratio))
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg', 0.74)
  } finally {
    URL.revokeObjectURL(url)
  }
}
export async function poster(title: string, notes: Note[]) {
  const measure = document.createElement('canvas').getContext('2d')!
  const width = 720
  const gutter = 48
  let y = 64
  const draws: ((ctx: CanvasRenderingContext2D) => void)[] = []
  function line(value: string, size: number, color: string) {
    const font = size + 'px system-ui, sans-serif'
    measure.font = font
    let buffer = ''
    function flush() {
      const baseline = y
      const text = buffer
      draws.push((ctx) => {
        ctx.font = font
        ctx.fillStyle = color
        ctx.fillText(text, gutter, baseline)
      })
      y += size * 1.65
      buffer = ''
    }
    for (const char of value) {
      if (char === '\n') {
        flush()
        continue
      }
      if (
        buffer &&
        measure.measureText(buffer + char).width > width - 2 * gutter
      ) {
        flush()
      }
      buffer += char
    }
    flush()
  }
  line('片刻', 20, '#516cca')
  line(title, 32, '#1d2534')
  for (const note of notes) {
    for (const [i, p] of [note.first, ...note.later].entries()) {
      y += 20
      line((i ? '后来 · ' : '') + p.date, 20, '#516cca')
      if (p.text) {
        line(p.text, 24, '#262b36')
      }
      for (const url of p.photos) {
        const img = await image(url)
        const w = Math.min(width - 2 * gutter, (480 * img.width) / img.height)
        const h = (w * img.height) / img.width
        const top = y
        draws.push((ctx) => ctx.drawImage(img, gutter, top, w, h))
        y += h + 24
      }
      if (y > 16000) {
        throw MomentsError.MOMENTS_INVALID('这段故事超过长图尺寸，请按片段导出或使用分享码')
      }
    }
  }
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = Math.ceil(y + 24)
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  for (const draw of draws) {
    draw(ctx)
  }
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(MomentsError.MOMENTS_INVALID('图片生成失败'))),
      'image/png',
    ),
  )
}
