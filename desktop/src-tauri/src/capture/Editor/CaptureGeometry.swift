import CoreGraphics
import Foundation

// Image coordinates always have a top-left origin and use physical pixels. Window frames
// are the only bottom-left rectangles. Keep the transform per display, including its offset.
struct CaptureGeometry {
  let screen: CGRect
  let pixels: CGSize
  let viewport: CGRect

  init(screen: CGRect, pixels: CGSize, fit: Bool = false) {
    self.screen = screen
    self.pixels = pixels
    if fit {
      let ratio = min((screen.width - 64) / pixels.width, (screen.height - 150) / pixels.height, 1)
      let size = CGSize(width: pixels.width * ratio, height: pixels.height * ratio)
      viewport = CGRect(x: (screen.width - size.width) / 2, y: (screen.height - size.height) / 2, width: size.width, height: size.height)
    } else { viewport = CGRect(origin: .zero, size: screen.size) }
  }

  var extent: CGRect { CGRect(origin: .zero, size: pixels) }
  var sx: CGFloat { pixels.width / viewport.width }
  var sy: CGFloat { pixels.height / viewport.height }

  func imagePoint(_ view: CGPoint) -> CGPoint {
    CGPoint(x: (view.x - viewport.minX) * sx, y: (view.y - viewport.minY) * sy).clamped(to: extent)
  }

  func sample(_ point: CGPoint) -> CGPoint {
    CGPoint(x: min(pixels.width - 1, max(0, floor(point.x))), y: min(pixels.height - 1, max(0, floor(point.y))))
  }

  func viewPoint(_ point: CGPoint) -> CGPoint {
    CGPoint(x: viewport.minX + point.x / sx, y: viewport.minY + point.y / sy)
  }

  func viewRect(_ pixels: CGRect) -> CGRect {
    CGRect(origin: viewPoint(pixels.origin), size: CGSize(width: pixels.width / sx, height: pixels.height / sy))
  }

  func globalRect(_ pixels: CGRect) -> CGRect {
    let r = viewRect(pixels)
    return CGRect(x: screen.minX + r.minX, y: screen.maxY - r.maxY, width: r.width, height: r.height)
  }

  func selection(_ rect: CGRect) -> CGRect {
    let clipped = rect.standardized.integral.intersection(extent)
    return clipped.isEmpty ? .zero : clipped
  }
}

extension CGPoint {
  func clamped(to rect: CGRect) -> CGPoint {
    CGPoint(x: min(rect.maxX, max(rect.minX, x)), y: min(rect.maxY, max(rect.minY, y)))
  }

  func adding(_ delta: CGPoint) -> CGPoint { CGPoint(x: x + delta.x, y: y + delta.y) }
  func minus(_ p: CGPoint) -> CGPoint { CGPoint(x: x - p.x, y: y - p.y) }
  func distance(_ p: CGPoint) -> CGFloat { hypot(x - p.x, y - p.y) }

  func snapped(from start: CGPoint, arrow: Bool) -> CGPoint {
    let delta = minus(start)
    if arrow {
      let step = CGFloat.pi / 4
      let angle = (atan2(delta.y, delta.x) / step).rounded() * step, radius = distance(start)
      return CGPoint(x: start.x + cos(angle) * radius, y: start.y + sin(angle) * radius)
    }
    let side = max(abs(delta.x), abs(delta.y))
    return start.adding(CGPoint(x: delta.x < 0 ? -side : side, y: delta.y < 0 ? -side : side))
  }
}

extension CGRect {
  init(between a: CGPoint, and b: CGPoint) {
    self.init(x: min(a.x, b.x), y: min(a.y, b.y), width: abs(a.x - b.x), height: abs(a.y - b.y))
  }
  var center: CGPoint { CGPoint(x: midX, y: midY) }
  func offset(_ delta: CGPoint) -> CGRect { offsetBy(dx: delta.x, dy: delta.y) }
  func expanded(_ radius: CGFloat) -> CGRect { insetBy(dx: -radius, dy: -radius) }
  func placed(in rect: CGRect) -> CGRect {
    let w = min(width, rect.width), h = min(height, rect.height)
    return CGRect(x: min(max(minX, rect.minX), rect.maxX - w), y: min(max(minY, rect.minY), rect.maxY - h),
                  width: w, height: h)
  }

  func contact(toward p: CGPoint, ellipse: Bool) -> CGPoint {
    let dx = (p.x - midX) / max(0.01, width / 2), dy = (p.y - midY) / max(0.01, height / 2)
    let ratio = 1 / max(0.01, ellipse ? hypot(dx, dy) : max(abs(dx), abs(dy)))
    return CGPoint(x: midX + (p.x - midX) * ratio, y: midY + (p.y - midY) * ratio)
  }
}

enum ResizeHandle: CaseIterable {
  case topLeft, topRight, bottomRight, bottomLeft, top, right, bottom, left

  var x: CGFloat {
    switch self {
    case .topLeft, .left, .bottomLeft: return 0
    case .topRight, .right, .bottomRight: return 1
    default: return 0.5
    }
  }
  var y: CGFloat {
    switch self {
    case .topLeft, .top, .topRight: return 0
    case .bottomLeft, .bottom, .bottomRight: return 1
    default: return 0.5
    }
  }
  func point(in r: CGRect) -> CGPoint { CGPoint(x: r.minX + x * r.width, y: r.minY + y * r.height) }

  static func hit(_ p: CGPoint, in rect: CGRect, radius: CGFloat, edges: Bool = true) -> ResizeHandle? {
    guard !rect.isEmpty, rect.expanded(radius).contains(p) else { return nil }
    let nearest = allCases.min { $0.point(in: rect).distance(p) < $1.point(in: rect).distance(p) }
    if let nearest, nearest.point(in: rect).distance(p) <= radius { return nearest }
    guard edges else { return nil }
    if abs(p.y - rect.minY) < radius / 2 { return .top }
    if abs(p.y - rect.maxY) < radius / 2 { return .bottom }
    if abs(p.x - rect.minX) < radius / 2 { return .left }
    if abs(p.x - rect.maxX) < radius / 2 { return .right }
    return nil
  }

  func resize(_ rect: CGRect, to point: CGPoint, limit: CGRect, proportional: Bool) -> CGRect {
    let anchor = CGPoint(x: rect.maxX - x * rect.width, y: rect.maxY - y * rect.height)
    let p = point.clamped(to: limit)
    var w = x == 0.5 ? rect.width : abs(anchor.x - p.x)
    var h = y == 0.5 ? rect.height : abs(anchor.y - p.y)
    let left = p.x < anchor.x, up = p.y < anchor.y
    if proportional && rect.width > 0 && rect.height > 0 {
      let ratio = rect.width / rect.height
      let maxW = x == 0.5 ? 2 * min(anchor.x - limit.minX, limit.maxX - anchor.x) :
        (left ? anchor.x - limit.minX : limit.maxX - anchor.x)
      let maxH = y == 0.5 ? 2 * min(anchor.y - limit.minY, limit.maxY - anchor.y) :
        (up ? anchor.y - limit.minY : limit.maxY - anchor.y)
      w = min(maxW, maxH * ratio, x == 0.5 ? h * ratio : y == 0.5 ? w : max(w, h * ratio))
      h = w / ratio
    }
    return CGRect(x: anchor.x - (x == 0.5 ? w / 2 : left ? w : 0),
                  y: anchor.y - (y == 0.5 ? h / 2 : up ? h : 0), width: w, height: h)
  }
}
