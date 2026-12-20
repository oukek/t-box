import AppKit
import CoreImage

/// Every consumer starts from the crop. No filter or loupe can sample outside it.
/// Solid redactions go in first (to protect filter kernels) and last (to stay opaque).
enum PrivacyRenderer {
  private static let filters = CIContext(options: [.cacheIntermediates: false])
  static func render(_ source: CGImage, crop: CGRect, marks: [CaptureMark], recognition: Bool = false) -> CGImage? {
    guard !crop.isEmpty, source.extent.contains(crop), let base = source.cropping(to: crop) else { return nil }
    let masks = marks.filter { $0.tool.privacy && $0.bounds.intersects(crop) }
    guard !masks.isEmpty else { return base }
    guard let ctx = CaptureImage.context(base.width, base.height) else { return nil }
    ctx.topLeft(crop.height)
    ctx.translateBy(x: -crop.minX, y: -crop.minY)
    ctx.drawTopLeft(base, in: crop)
    if recognition {
      // Conservative on purpose: OCR and error-correcting codes must not recover hidden data.
      ctx.setFillColor(CGColor(gray: 0, alpha: 1))
      for mask in masks { ctx.fill(mask.bounds.expanded(3 * mask.scale).integral) }
      return ctx.makeImage()
    }
    let covers = masks.filter { $0.tool == .cover }
    for mark in covers { cover(mark, in: ctx) }
    for mark in masks where mark.tool != .cover {
      let radius = mark.style.strength * mark.scale
      let area = mark.bounds.expanded(radius * 3 + 2).integral.intersection(crop)
      guard !area.isEmpty else { continue }
      autoreleasepool {
        let local = area.offsetBy(dx: -crop.minX, dy: -crop.minY)
        guard let input = ctx.makeImage()?.cropping(to: local) else { cover(mark, in: ctx); return }
        let original = CIImage(cgImage: input)
        let blurred = mark.tool == .blur
          ? original.clampedToExtent().applyingFilter("CIGaussianBlur", parameters: [kCIInputRadiusKey: radius])
          : original.clampedToExtent().applyingFilter("CIPixellate", parameters: [kCIInputScaleKey: radius])
        guard let output = filters.createCGImage(blurred, from: original.extent) else { cover(mark, in: ctx); return }
        ctx.saveGState()
        clip(mark, in: ctx)
        ctx.drawTopLeft(output, in: area)
        ctx.restoreGState()
      }
    }
    for mark in covers { cover(mark, in: ctx) }
    return ctx.makeImage()
  }

  static func cover(_ mark: CaptureMark, in ctx: CGContext) {
    ctx.saveGState()
    clip(mark, in: ctx)
    ctx.setFillColor(mark.tool == .cover ? mark.style.color.color.cgColor : CGColor(gray: 0.14, alpha: 1))
    ctx.fill(mark.bounds.expanded(2).integral)
    ctx.restoreGState()
  }

  private static func clip(_ mark: CaptureMark, in ctx: CGContext) {
    ctx.setShouldAntialias(false)
    if mark.freehand {
      ctx.addPath(mark.path.copy(strokingWithWidth: mark.stroke, lineCap: .round, lineJoin: .round, miterLimit: 1))
      ctx.clip()
    } else {
      ctx.clip(to: mark.rect.integral)
    }
  }
}
