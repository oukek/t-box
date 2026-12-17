const mime = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/(?:\*|[a-z0-9][a-z0-9!#$&^_.+-]*)$/
const extension = /^\.[a-z0-9][a-z0-9+_-]{0,15}$/

export function validFileReceiverTypes(types: unknown): types is string[] {
  return Array.isArray(types) && types.length > 0 && types.length <= 32 && new Set(types).size === types.length &&
    types.every((type) => typeof type === 'string' && type.length <= 96 && (mime.test(type) || extension.test(type)))
}

export function matchesFileReceiverType(types: readonly string[], file: { name: string, type: string }) {
  const contentType = file.type.toLowerCase()
  return types.some((type) => type.startsWith('.')
    ? file.name.toLowerCase().endsWith(type)
    : type.endsWith('/*') ? contentType.startsWith(type.slice(0, -1)) : contentType === type)
}
