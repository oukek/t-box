export interface DocumentSize {
  width: number
  height: number
}

export function validSize(value: unknown): value is DocumentSize {
  if (!value || typeof value !== 'object') {
    return false
  }
  const { width, height } = value as DocumentSize
  return Number.isInteger(width) && width >= 350 && width <= 3840 &&
    Number.isInteger(height) && height >= 360 && height <= 2160
}

export function documentSizes(input: unknown): Record<string, DocumentSize> | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return
  }
  const pairs = Object.entries(input).filter(([key, size]) =>
    /^action:[a-z][\w-]{0,63}:[a-z][\w-]{0,63}$/.test(key) && validSize(size))
  return pairs.length ? Object.fromEntries(pairs.slice(0, 64).map(([key, { width, height }]) => [key, { width, height }])) : undefined
}
