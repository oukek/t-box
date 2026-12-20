export interface PanelEntry {
  appId: string
  name: string
  prefix?: string
  pattern?: string
  keyword?: string
  previewOnSelect?: boolean
  selectionOnly?: boolean
}

const patterns = new WeakMap<PanelEntry, RegExp>()
function matchesPattern(source: PanelEntry, text: string) {
  if (!source.pattern) {
    return false
  }
  let compiled = patterns.get(source)
  if (!compiled) {
    compiled = new RegExp(source.pattern, 'i')
    patterns.set(source, compiled)
  }
  return compiled.test(text)
}

/** Prefer an explicit app ID. A duplicate label is never resolved by ranking. */
export function matchPanel<T extends PanelEntry>(input: string, sources: readonly T[]) {
  const clean = input.trimStart()
  if (!clean || clean.length > 2100) {
    return
  }
  const named = (word: string) => !!word && clean.slice(0, word.length).toLowerCase() === word.toLowerCase() &&
    /^\s/.test(clean.slice(word.length))
  for (const field of ['prefix', 'appId', 'name', 'pattern'] as const) {
    const matches = sources.filter((source) => {
      const keyword = source[field]
      if (!keyword || source.selectionOnly) {
        return false
      }
      if (field === 'pattern') {
        return matchesPattern(source, clean.trim())
      }
      return field === 'prefix' ? clean.startsWith(keyword) : named(keyword)
    })
    if (matches.length) {
      const source = matches[0]!
      if (matches.length > 1) {
        return { ambiguous: true as const }
      }
      const length = field === 'pattern' ? 0 : source[field]!.length
      return { source, query: clean.slice(length).trim(), ambiguous: false as const }
    }
  }
}

export function replacePanelQuery(source: PanelEntry, value: string) {
  // Never send a provider's fill text to another app, even if it looks like a command.
  if (matchesPattern(source, value)) {
    return value
  }
  return (source.prefix ?? (source.keyword ?? source.appId) + ' ') + value
}
