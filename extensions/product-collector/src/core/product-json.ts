import type { Asset, Product } from './types'

// Explicit public fields: raw source payloads may contain videos and unrelated metadata.
export function serializeProduct(product: Product): string {
  const videoUrls = new Set(product.assets.filter((asset) => asset.role === 'video').map((asset) => asset.url))
  const images = (role: Asset['role']) => product.assets
    .filter((asset) => asset.role === role && !videoUrls.has(asset.url))
    .map((asset) => asset.url)
  const carousel = images('main')
  return JSON.stringify({
    schemaVersion: 1,
    id: product.id,
    source: {
      platform: product.platform,
      platformName: product.platformName,
      id: product.sourceId,
      url: product.sourceUrl,
      capturedAt: product.capturedAt,
    },
    title: product.title,
    description: product.description,
    brand: product.brand,
    sku: product.sku,
    spu: product.spu,
    category: product.category,
    tags: product.tags,
    price: product.price,
    stock: product.stock,
    sold: product.sold,
    seller: product.seller,
    attributes: product.attributes,
    packaging: product.packaging,
    images: {
      main: carousel[0] ?? null,
      // The carousel includes its cover, preserving the source order.
      carousel,
      detail: images('detail'),
      variant: images('variant'),
      sizeChart: images('size-chart'),
    },
    instructions: images('instruction'),
    variants: product.variants.map((variant) => ({
      id: variant.id,
      sku: variant.sku,
      name: variant.name || variant.attributes.map((attribute) => attribute.value).join(' / ') || variant.sku || variant.id,
      attributes: variant.attributes,
      price: variant.price,
      currency: variant.currency,
      stock: variant.stock,
      images: variant.images.filter((url) => !videoUrls.has(url)),
    })),
  }, null, 2)
}
