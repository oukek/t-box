import AppKit

/// Retain compressed frames and small previews. No raw screen pixels or temp files are
/// persisted. Only the final export allocates the full canvas.
final class ScrollStitcher {
  enum Result: Equatable { case added, duplicate, ambiguous, limit }
  struct Summary {
    let width: Int
    let height: Int
    let count: Int
    let preview: CGImage?
  }
  private struct Part {
    let png: Data
    let thumbnail: CGImage
    let top: Int
    let seam: Int
  }
  private var parts = [Part]()
  private var last: ScrollSignature?
  private let pixelLimit: Int
  private let memoryLimit: Int
  private var bytes = 0
  var count: Int { parts.count }
  var width: Int { last?.width ?? 0 }
  var height: Int { (parts.last?.top ?? 0) + (last?.height ?? 0) }

  init(pixelLimit: Int = 48_000_000, memoryLimit: Int = 128 * 1024 * 1024) {
    self.pixelLimit = pixelLimit
    self.memoryLimit = memoryLimit
  }

  func add(_ frame: CGImage) -> Result {
    guard let signature = ScrollSignature(frame) else { return .ambiguous }
    var top = 0, seam = 0
    if let last {
      switch last.match(signature) {
      case .same: return .duplicate
      case .uncertain: return .ambiguous
      case .aligned(let offset, let cut): top = (parts.last?.top ?? 0) + offset; seam = cut
      }
    }
    guard frame.width <= pixelLimit / (top + frame.height), count < 160 else { return .limit }
    let ratio = min(1.0, 320.0 / Double(frame.width), 800.0 / Double(frame.height))
    let w = max(1, Int(Double(frame.width) * ratio)), h = max(1, Int(Double(frame.height) * ratio))
    guard let ctx = CaptureImage.context(w, h), let data = CaptureImage.png(frame) else { return .limit }
    let cost = data.count + ctx.bytesPerRow * h
    guard cost + bytes <= memoryLimit else { return .limit }
    ctx.interpolationQuality = .medium
    ctx.draw(frame, in: CGRect(x: 0, y: 0, width: w, height: h))
    guard let thumbnail = ctx.makeImage() else { return .limit }
    parts.append(Part(png: data, thumbnail: thumbnail, top: top, seam: seam))
    last = signature
    bytes += cost
    return .added
  }

  func undo() {
    guard parts.count > 1, let previous = CaptureImage.decode(parts[parts.count - 2].png),
          let signature = ScrollSignature(previous) else { return }
    let removed = parts.removeLast()
    bytes -= removed.png.count + removed.thumbnail.bytesPerRow * removed.thumbnail.height
    last = signature
  }

  var summary: Summary { Summary(width: width, height: height, count: count, preview: render(preview: true)) }

  func render(preview: Bool = false) -> CGImage? {
    guard let last, !parts.isEmpty else { return nil }
    let scale = preview ? min(1, CGFloat(320) / CGFloat(width), CGFloat(1400) / CGFloat(height)) : 1
    let w = max(1, Int((CGFloat(width) * scale).rounded())), h = max(1, Int((CGFloat(height) * scale).rounded()))
    guard let ctx = CaptureImage.context(w, h) else { return nil }
    ctx.topLeft(CGFloat(h))
    ctx.scaleBy(x: CGFloat(w) / CGFloat(width), y: CGFloat(h) / CGFloat(height))
    ctx.interpolationQuality = preview ? .medium : .none
    // Cross-fade is deliberately avoided: a single hard seam inside the matched area
    // keeps one-pixel type crisp and includes the sticky header/footer exactly once.
    for part in parts {
      let ok = autoreleasepool { () -> Bool in
        guard let frame = preview ? part.thumbnail : CaptureImage.decode(part.png) else { return false }
        ctx.saveGState()
        ctx.clip(to: CGRect(x: 0, y: part.top + part.seam, width: width, height: last.height - part.seam))
        ctx.drawTopLeft(frame, in: CGRect(x: 0, y: part.top, width: width, height: last.height))
        ctx.restoreGState()
        return true
      }
      if !ok { return nil }
    }
    return ctx.makeImage()
  }
}
