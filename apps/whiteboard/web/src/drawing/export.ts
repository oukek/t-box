import type { AppClient } from '@t-box/app-sdk'
import type { Board } from '@t-box/whiteboard-contracts'
import { APPLICATION_FILE_MAX_BYTES } from '@t-box/app-sdk'
import { assetsOf, BoardError } from '@t-box/whiteboard-contracts'
import { h, render } from 'vue'
import { loadImage, packSource } from '../storage/media'
import { fragment, visible } from './document'
import { expand, fullBounds } from './geometry'
import Graph from './Graph.vue'

export type Output = 'copy' | 'png' | 'svg' | 'file' | 'share'
export interface ExportSettings {
  factor: number
  padding: number
  transparent: boolean
  selection: boolean
}
function svgDocument(board: Board, images: Record<string, string>, keys: string[], settings: ExportSettings) {
  const doc = visible(settings.selection && keys.length ? fragment(board, keys) : board)
  if (!doc.blocks.length) {
    throw BoardError.BOARD_INVALID('请先绘制或选择要导出的图形')
  }
  if (assetsOf({ ...board, ...doc }).some((hash) => !images[hash])) {
    throw BoardError.BOARD_MISSING('有图片未加载完成，请稍后再试')
  }
  const box = expand(fullBounds(doc), settings.padding)
  const width = Math.ceil(box.w * settings.factor)
  const height = Math.ceil(box.h * settings.factor)
  if (width > 8192 || height > 8192 || width * height > 16000000) {
    throw BoardError.BOARD_LIMIT('导出尺寸过大，请降低倍率或只导出选区')
  }
  const node = document.createElement('div')
  const content = h(
    'svg',
    { xmlns: 'http://www.w3.org/2000/svg', viewBox: [box.x, box.y, box.w, box.h].join(' '), width, height },
    [
      ...(settings.transparent
        ? []
        : [h('rect', { x: box.x, y: box.y, width: box.w, height: box.h, fill: board.background })]),
      h(Graph, { doc, images }),
    ],
  )
  render(content, node)
  const source = new XMLSerializer().serializeToString(node.firstElementChild!)
  render(null, node)
  return { width, height, source }
}
async function renderPng({ source, width, height }: ReturnType<typeof svgDocument>) {
  const url = URL.createObjectURL(new Blob([source], { type: 'image/svg+xml;charset=utf-8' }))
  try {
    const image = await loadImage(url)
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      throw BoardError.BOARD_LIMIT('无法生成图片，请缩小导出范围')
    }
    ctx.drawImage(image, 0, 0, width, height)
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((value) => (value ? resolve(value) : reject(BoardError.BOARD_LIMIT())), 'image/png'),
    )
  } finally {
    URL.revokeObjectURL(url)
  }
}
export async function output(
  client: AppClient,
  mode: Output,
  board: Board,
  images: Record<string, string>,
  keys: string[],
  settings: ExportSettings,
) {
  const title = board.title.replace(/[\\/:*?"<>|]/g, '-').trim() || '画板'
  if (mode === 'file') {
    const source = packSource(board, images)
    return client.files.save(new File([source], title + '.arkboard', { type: source.type }))
  }
  const svg = svgDocument(board, images, keys, settings)
  if (mode === 'svg') {
    const file = new File([svg.source], title + '.svg', { type: 'image/svg+xml' })
    if (file.size > APPLICATION_FILE_MAX_BYTES) {
      throw BoardError.BOARD_LIMIT('SVG 超过 10 MB，请选中部分图形再导出')
    }
    return client.files.save(file)
  }
  const image = await renderPng(svg)
  if (image.size > APPLICATION_FILE_MAX_BYTES) {
    throw BoardError.BOARD_LIMIT('图片超过 10 MB，请降低导出倍率或仅导出选中图形')
  }
  if (mode === 'copy') {
    if (!(await client.clipboard.write(image))) {
      throw BoardError.BOARD_UNAVAILABLE('剪贴板不可用，请选择保存 PNG')
    }
    return true
  }
  const file = new File([image], title + '.png', { type: 'image/png' })
  return mode === 'share' ? client.files.share(file) : client.files.save(file)
}
