export interface WorkspaceSize { width: number, height: number }
export interface WindowBounds extends WorkspaceSize { x: number, y: number }
export type WindowLayout = 'normal' | 'maximized' | 'left' | 'right'
export interface WindowPlacement {
  normal: WindowBounds | null
  placedIn?: WorkspaceSize
  layout: WindowLayout
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max))

export function constrainWindow(bounds: WindowBounds, space: WorkspaceSize): WindowBounds {
  const width = clamp(bounds.width, Math.min(280, space.width), space.width)
  const height = clamp(bounds.height, Math.min(220, space.height), space.height)
  return { width, height, x: clamp(bounds.x, 0, space.width - width), y: clamp(bounds.y, 0, space.height - height) }
}

// Leave enough title bar to drag back, including room beyond the traffic lights.
export function moveWindowBounds(bounds: WindowBounds, space: WorkspaceSize): WindowBounds {
  const grip = Math.min(160, bounds.width, space.width)
  return {
    ...bounds,
    x: clamp(bounds.x, grip - bounds.width, space.width - grip),
    y: clamp(bounds.y, 0, Math.max(0, space.height - 36)),
  }
}

export function windowBounds(item: WindowPlacement & { id: number }, space: WorkspaceSize): WindowBounds {
  const { width, height } = space
  if (item.layout === 'maximized') {
    return { x: 0, y: 0, width, height }
  }
  const half = Math.floor(width / 2)
  if (item.layout === 'left') {
    return { x: 0, y: 0, width: half, height }
  }
  if (item.layout === 'right') {
    return { x: half, y: 0, width: width - half, height }
  }
  if (item.normal && item.placedIn?.width === width && item.placedIn.height === height) {
    return moveWindowBounds(item.normal, space)
  }
  const w = Math.round(width * 0.86)
  const h = Math.round(height * 0.84)
  const offset = ((item.id - 1) % 4) * 16
  return constrainWindow(item.normal ?? { width: w, height: h, x: (width - w) / 2 + offset, y: (height - h) / 2 + offset }, space)
}

export function resizeWindow(bounds: WindowBounds, space: WorkspaceSize, edge: string, dx: number, dy: number): WindowBounds {
  const minWidth = Math.min(280, bounds.width)
  const minHeight = Math.min(220, bounds.height)
  const right = bounds.x + bounds.width
  const bottom = bounds.y + bounds.height
  const x = edge.includes('w') ? clamp(bounds.x + dx, Math.min(0, bounds.x), right - minWidth) : bounds.x
  const y = edge.includes('n') ? clamp(bounds.y + dy, 0, Math.min(bottom - minHeight, Math.max(0, space.height - 36))) : bounds.y
  const width = edge.includes('e') ? clamp(bounds.width + dx, minWidth, Math.min(space.width, Math.max(bounds.width, space.width - x))) : right - x
  const height = edge.includes('s') ? clamp(bounds.height + dy, minHeight, Math.max(bounds.height, space.height - y)) : bottom - y
  return { x, y, width, height }
}
