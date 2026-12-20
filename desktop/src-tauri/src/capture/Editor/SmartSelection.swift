import CoreGraphics
import Foundation

/// Straight colour boundaries in the frozen bitmap. No accessibility permission,
/// window hierarchy, network lookup, or continuous screen sampling is needed.
struct SmartSelection {
  struct Edge {
    let coordinate: CGFloat
    let start: CGFloat
    let end: CGFloat
    var length: CGFloat { end - start }
    func crosses(_ point: CGFloat) -> Bool { point >= start - 2 && point <= end + 2 }
  }
  let vertical: [Edge]
  let horizontal: [Edge]
  let extent: CGRect

  static func analyze(_ source: CGImage) -> Self? {
    let scale = min(1, 1680 / max(source.extent.width, source.extent.height))
    let w = max(1, Int(source.extent.width * scale)), h = max(1, Int(source.extent.height * scale))
    guard !Task.isCancelled, let ctx = CaptureImage.context(w, h),
          let bytes = ctx.data?.assumingMemoryBound(to: UInt8.self) else { return nil }
    ctx.interpolationQuality = .low
    ctx.draw(source, in: CGRect(x: 0, y: 0, width: w, height: h))
    let row = ctx.bytesPerRow
    let xScale = source.extent.width / CGFloat(w), yScale = source.extent.height / CGFloat(h)
    @inline(__always) func delta(_ i: Int, _ j: Int) -> Int {
      max(abs(Int(bytes[i]) - Int(bytes[j])), abs(Int(bytes[i + 1]) - Int(bytes[j + 1])),
          abs(Int(bytes[i + 2]) - Int(bytes[j + 2])))
    }
    // At least one side of a true border stays relatively flat. Requiring this
    // rejects most text stems and photographic texture, including wallpaper.
    func scan(count: Int, length: Int, step: Int, along: Int, sx: CGFloat, sy: CGFloat) -> [Edge] {
      guard count > 1, length > 8 else { return [] }
      var edges = [Edge]()
      for x in 1..<count {
        if Task.isCancelled { return [] }
        var start = -1, last = -1
        for y in 0...length {
          let i = x * step + y * along
          if y < length && delta(i, i - step) >= 9 &&
              (y == 0 || delta(i, i - along) <= 10 || delta(i - step, i - step - along) <= 10) {
            if start < 0 { start = y }
            last = y
          } else if start >= 0 && (y - last > 2 || y == length) {
            if last - start >= 9 {
              edges.append(Edge(coordinate: (CGFloat(x) * sx).rounded(), start: (CGFloat(start) * sy).rounded(),
                                end: (CGFloat(last + 1) * sy).rounded()))
            }
            start = -1
          }
        }
      }
      return Array(edges.sorted { $0.length > $1.length }.prefix(1600))
    }
    let v = scan(count: w, length: h, step: 4, along: row, sx: xScale, sy: yScale)
    let u = scan(count: h, length: w, step: row, along: 4, sx: yScale, sy: xScale)
    return Task.isCancelled ? nil : Self(vertical: v, horizontal: u, extent: source.extent)
  }

  func regions(at point: CGPoint, in window: CGRect) -> [CGRect] {
    let bounds = window.intersection(extent)
    guard bounds.contains(point) else { return [] }
    func pairs(_ edges: [Edge], at p: CGFloat, through t: CGFloat, min a: CGFloat, max b: CGFloat,
               start: CGFloat, end: CGFloat) -> [(Edge, Edge)] {
      let hits = edges.filter { $0.crosses(t) && $0.coordinate > a + 2 && $0.coordinate < b - 2 }
      let before = hits.filter { $0.coordinate <= p }.sorted { $0.coordinate > $1.coordinate }.prefix(5)
      let after = hits.filter { $0.coordinate > p }.sorted { $0.coordinate < $1.coordinate }.prefix(5)
      let lower = Array(before) + [Edge(coordinate: a, start: start, end: end)]
      let upper = Array(after) + [Edge(coordinate: b, start: start, end: end)]
      return lower.flatMap { l in upper.compactMap { r in r.coordinate - l.coordinate >= 14 ? (l, r) : nil } }
    }
    let columns = pairs(vertical, at: point.x, through: point.y, min: bounds.minX, max: bounds.maxX,
                        start: bounds.minY, end: bounds.maxY)
    let rows = pairs(horizontal, at: point.y, through: point.x, min: bounds.minY, max: bounds.maxY,
                     start: bounds.minX, end: bounds.maxX)
    var found = [CGRect]()
    func supports(_ edge: Edge, _ start: CGFloat, _ end: CGFloat) -> Bool {
      let run = min(end, edge.end) - max(start, edge.start)
      return run >= (end - start) * 0.56 || (run >= 9 && run + 14 >= end - start)
    }
    for (l, r) in columns {
      let x = l.coordinate, right = r.coordinate
      for (t, b) in rows {
        let y = t.coordinate, bottom = b.coordinate
        guard supports(l, y, bottom), supports(r, y, bottom),
              supports(t, x, right), supports(b, x, right) else { continue }
        let rect = CGRect(x: x, y: y, width: right - x, height: bottom - y)
        if rect != bounds { found.append(rect) }
      }
    }
    var result = [CGRect]()
    for rect in found.sorted(by: { $0.width * $0.height < $1.width * $1.height }) {
      if let previous = result.last, (!rect.expanded(2).contains(previous) ||
        (rect.width - previous.width < 7 && rect.height - previous.height < 7)) { continue }
      if rect.width > bounds.width - 6 && rect.height > bounds.height - 6 { continue }
      result.append(rect)
      if result.count >= 6 { break }
    }
    return result
  }
}
