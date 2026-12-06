// An app can override the canvas color with an opaque #rrggbb theme-color meta.
export function observeStatusBackground(send: (color: string) => void) {
  const root = document.documentElement
  let previous: string | undefined
  function update() {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.content
    let color = meta && /^#[0-9a-f]{6}$/i.test(meta) ? meta.toLowerCase() : undefined
    if (!color) {
      for (const element of [document.body, root]) {
        const rgb = getComputedStyle(element).backgroundColor.match(/^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/)
        if (rgb) {
          color = '#' + rgb.slice(1).map((value) => Number(value).toString(16).padStart(2, '0')).join('')
          break
        }
      }
    }
    color ??= '#f4f6f8'
    if (color !== previous) {
      previous = color
      send(color)
    }
  }
  const observer = new MutationObserver(update)
  observer.observe(root, { attributes: true })
  observer.observe(document.body, { attributes: true })
  observer.observe(document.head, { attributes: true, attributeFilter: ['content', 'name'], childList: true, subtree: true })
  window.addEventListener('resize', update)
  update()
  return () => {
    observer.disconnect()
    window.removeEventListener('resize', update)
  }
}
