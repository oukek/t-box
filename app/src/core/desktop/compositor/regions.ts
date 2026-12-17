export interface Box {
  left: number
  top: number
  right: number
  bottom: number
}

export function intersect(a: Box, b: Box) {
  const left = Math.max(a.left, b.left)
  const right = Math.min(a.right, b.right)
  const top = Math.max(a.top, b.top)
  const bottom = Math.min(a.bottom, b.bottom)
  return left < right && top < bottom ? { left, top, right, bottom } : undefined
}

// Disjoint pieces avoid even-odd holes becoming clickable again where two
// occluders overlap. Coordinates stay in viewport units until final placement.
export function subtract(box: Box, cover: Box): Box[] {
  const cut = intersect(box, cover)
  if (!cut) {
    return [box]
  }
  return [
    { ...box, bottom: cut.top },
    { ...box, top: cut.bottom },
    { ...cut, left: box.left, right: cut.left },
    { ...cut, left: cut.right, right: box.right },
  ].filter((r) => r.left < r.right && r.top < r.bottom)
}
