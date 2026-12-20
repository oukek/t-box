import Foundation

struct SelectionRatio: Equatable {
  let width: Int
  let height: Int
  var value: CGFloat { CGFloat(width) / CGFloat(height) }
  init(_ w: Int, _ h: Int) {
    var a = max(1, w), b = max(1, h)
    while b != 0 { (a, b) = (b, a % b) }
    width = max(1, w) / a
    height = max(1, h) / a
  }

  /// Prefer exact pixel multiples for common aspect ratios. For a very large
  /// custom divisor, use nearest-pixel rounding so a resize stays continuous.
  func size(_ desired: CGSize, within limit: CGSize) -> CGSize {
    let cap = min(limit.width, limit.height * value)
    guard cap >= 1, cap / value >= 1 else { return .zero }
    let target = min(cap, max(1, desired.width, desired.height * value))
    if max(width, height) <= 32, cap >= CGFloat(width) {
      let factor = max(1, min((limit.width / CGFloat(width)).rounded(.down), (limit.height / CGFloat(height)).rounded(.down), (target / CGFloat(width)).rounded()))
      return CGSize(width: factor * CGFloat(width), height: factor * CGFloat(height))
    }
    return CGSize(width: target.rounded(), height: max(1, (target / value).rounded()))
  }

  func crop(from anchor: CGPoint, to point: CGPoint, within limit: CGRect) -> CGRect {
    let left = point.x < anchor.x, up = point.y < anchor.y
    let a = CGPoint(x: anchor.x.rounded(), y: anchor.y.rounded()).clamped(to: limit)
    let available = CGSize(width: left ? a.x - limit.minX : limit.maxX - a.x,
                           height: up ? a.y - limit.minY : limit.maxY - a.y)
    let s = size(CGRect(between: a, and: point).size, within: available)
    return CGRect(x: left ? a.x - s.width : a.x, y: up ? a.y - s.height : a.y, width: s.width, height: s.height)
  }

  func resize(_ original: CGRect, handle: ResizeHandle, to p: CGPoint, in limit: CGRect) -> CGRect {
    let x = handle.x, y = handle.y
    let anchor = CGPoint(x: original.maxX - x * original.width, y: original.maxY - y * original.height)
    if x != 0.5 && y != 0.5 { return crop(from: anchor, to: p, within: limit) }
    let left = p.x < anchor.x, up = p.y < anchor.y
    let w = x == 0.5 ? 2 * min(anchor.x - limit.minX, limit.maxX - anchor.x) :
      (left ? anchor.x - limit.minX : limit.maxX - anchor.x)
    let h = y == 0.5 ? 2 * min(anchor.y - limit.minY, limit.maxY - anchor.y) :
      (up ? anchor.y - limit.minY : limit.maxY - anchor.y)
    let next = size(CGSize(width: x == 0.5 ? 0 : abs(p.x - anchor.x), height: y == 0.5 ? 0 : abs(p.y - anchor.y)),
                    within: CGSize(width: w, height: h))
    return CGRect(x: (anchor.x - (x == 0.5 ? next.width / 2 : left ? next.width : 0)).rounded(),
                  y: (anchor.y - (y == 0.5 ? next.height / 2 : up ? next.height : 0)).rounded(),
                  width: next.width, height: next.height).placed(in: limit)
  }
}

extension CaptureDocument {
  func applySize(width: Int, height: Int, lock: Bool) -> Bool {
    guard width > 0, height > 0, width <= image.width, height <= image.height else { return false }
    let origin = selection.isEmpty ? CGPoint(x: round((geometry.extent.width - CGFloat(width)) / 2),
      y: round((geometry.extent.height - CGFloat(height)) / 2)) : selection.origin
    let rect = CGRect(origin: origin, size: CGSize(width: width, height: height)).placed(in: geometry.extent)
    selectArea(rect, window: state.window, ratio: lock ? SelectionRatio(width, height) : nil)
    return true
  }
}
