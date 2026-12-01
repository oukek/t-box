import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { serializeProduct } from '../src/core/product-json'
import { normalizeProduct } from '../src/dianxiaomi/normalize'

const dom = new JSDOM('')
globalThis.DOMParser = dom.window.DOMParser

test('copies a complete product with ordered images and each SKU’s own name, attributes and images', () => {
  const product = normalizeProduct({
    idStr: '123',
    name: '商品标题',
    description: '商品描述',
    imgUrl: 'https://example.com/cover.jpg',
    previewImgs: ['https://example.com/second.jpg', 'https://example.com/third.jpg'],
    descImgs: 'https://example.com/detail.jpg',
    videoUrl: 'https://example.com/video.mp4',
    variant: [
      { skuId: 'red', name: '红色大号', attribute: { 颜色: '红色', 尺码: 'L' }, sourcePrice: 0, sourceCurrency: 'CNY', quantity: 0, imageUrls: ['https://example.com/red.jpg', 'https://example.com/red-back.jpg'] },
      { skuId: 'blue', attribute: { 颜色: '蓝色', 尺码: 'S' }, imageUrls: 'https://example.com/blue.jpg' },
      { skuId: 'empty', imageUrls: '' },
    ],
  })
  const before = JSON.stringify(product)
  const json = serializeProduct(product)
  const result = JSON.parse(json)
  assert.equal(result.title, '商品标题')
  assert.equal(result.description, '商品描述')
  assert.deepEqual(result.images.carousel, ['https://example.com/cover.jpg', 'https://example.com/second.jpg', 'https://example.com/third.jpg'])
  assert.equal(result.images.main, result.images.carousel[0])
  assert.deepEqual(result.images.detail, ['https://example.com/detail.jpg'])
  assert.deepEqual(result.variants[0], {
    id: 'red',
    sku: '',
    name: '红色大号',
    attributes: [{ name: '颜色', value: '红色' }, { name: '尺码', value: 'L' }],
    price: '0',
    currency: 'CNY',
    stock: 0,
    images: ['https://example.com/red.jpg', 'https://example.com/red-back.jpg'],
  })
  assert.equal(result.variants[1].name, '蓝色 / S')
  assert.deepEqual(result.variants[1].images, ['https://example.com/blue.jpg'])
  assert.deepEqual(result.variants[2].images, [])
  assert.equal(result.sourceData, undefined)
  assert.ok(!json.includes('video.mp4'))
  assert.equal(JSON.stringify(product), before)
})

test('handles products without images and excludes known video URLs also misclassified as images', () => {
  const product = normalizeProduct({ idStr: 'empty' })
  assert.equal(JSON.parse(serializeProduct(product)).images.main, null)
  const url = 'https://example.com/media'
  product.assets = [{ role: 'video', url, source: 'videoUrl' }, { role: 'main', url, source: 'imgUrl' }]
  product.variants = [{ id: 'v', sku: '', attributes: [], price: null, currency: null, stock: null, images: [url] }]
  const result = JSON.parse(serializeProduct(product))
  assert.deepEqual(result.images.carousel, [])
  assert.deepEqual(result.variants[0].images, [])
})
