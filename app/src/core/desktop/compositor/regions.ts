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

// The old bridge used 'pieces' for both painting and hit testing. New clients
// route grips to the shell without revealing the background underneath them.
export function compositionRegions(rect: Box, clip: Box, covers: { bounds: Box, radius: number }[], edges: Box[]) {
  const local = (box: Box) => [box.left - rect.left, box.top - rect.top, box.right - box.left, box.bottom - box.top]
  const rounded: number[][] = []
  let visible = [clip]
  let rectangular = [clip]
  for (const { bounds, radius } of covers) {
    rectangular = rectangular.flatMap((piece) => subtract(piece, bounds))
    if (radius > 0) {
      rounded.push([...local(bounds), radius])
    } else {
      visible = visible.flatMap((piece) => subtract(piece, bounds))
    }
  }
  const grips = edges.filter((edge) => intersect(clip, edge))
  let pieces = rectangular
  for (const grip of grips) {
    pieces = pieces.flatMap((piece) => subtract(piece, grip))
  }
  return {
    visible: visible.map(local),
    rectangular: rounded.length ? rectangular.map(local) : undefined,
    rounded,
    grips: grips.map(local),
    pieces: pieces.map(local),
  }
}
