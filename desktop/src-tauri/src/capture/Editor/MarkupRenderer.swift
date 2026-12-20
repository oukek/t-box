import AppKit

enum MarkupRenderer {
  static func flatten(_ source: CGImage, state: CaptureDocument.State) -> CGImage? {
    let crop = state.selection
    guard let base = PrivacyRenderer.render(source, crop: crop, marks: state.marks),
          let ctx = CaptureImage.context(base.width, base.height) else { return nil }
    ctx.topLeft(crop.height)
    ctx.translateBy(x: -crop.minX, y: -crop.minY)
    draw(in: ctx, crop: crop, protected: base, marks: state.marks)
    return ctx.makeImage()
  }

  static func draw(in ctx: CGContext, crop: CGRect, protected: CGImage, marks: [CaptureMark]) {
    ctx.saveGState()
    ctx.clip(to: crop)
    ctx.drawTopLeft(protected, in: crop)
    for mark in marks where !mark.tool.privacy { draw(mark, in: ctx, crop: crop, protected: protected) }
    ctx.restoreGState()
  }

  static func draw(_ mark: CaptureMark, in ctx: CGContext, crop: CGRect, protected: CGImage, editingTag: CGRect? = nil) {
    ctx.saveGState()
    defer { ctx.restoreGState() }
    let style = mark.style, width = mark.stroke, r = mark.rect, scale = mark.scale
    let color = style.color.color.cgColor
    ctx.setStrokeColor(color)
    ctx.setFillColor(color)
    ctx.setLineWidth(width)
    ctx.setLineCap(.round)
    ctx.setLineJoin(.round)
    if style.dashed { ctx.setLineDash(phase: 0, lengths: [width * 2.5, width * 2]) }
    switch mark.tool {
    case .rectangle, .ellipse, .note:
      let radius = min(style.radius * scale, min(r.width, r.height) / 2)
      let ellipse = mark.tool == .ellipse || (mark.tool == .note && style.ellipse)
      if ellipse { ctx.addEllipse(in: r) }
      else { ctx.addPath(CGPath(roundedRect: r, cornerWidth: radius, cornerHeight: radius, transform: nil)) }
      ctx.drawPath(using: style.filled && mark.tool != .note ? .fillStroke : .stroke)
      if mark.tool == .note && (editingTag != nil || !mark.text.isEmpty) {
        let tag = editingTag ?? mark.textRect
        if !tag.intersects(r) {
          arrow(in: ctx, from: tag.contact(toward: r.center, ellipse: false),
                to: r.contact(toward: tag.center, ellipse: ellipse), width: width, heads: 1)
        }
        if editingTag != nil { return }
        ctx.addPath(CGPath(roundedRect: tag, cornerWidth: 9 * scale, cornerHeight: 9 * scale, transform: nil))
        ctx.fillPath()
        text(mark.text, font: mark.font, color: style.color.contrast, in: tag.insetBy(dx: 10 * scale, dy: 7 * scale), ctx: ctx)
      }
    case .arrow:
      arrow(in: ctx, from: mark.start, to: mark.end, width: width, heads: style.arrow)
    case .pen, .highlight:
      if mark.tool == .highlight { ctx.setAlpha(0.38) }
      ctx.addPath(mark.path)
      ctx.strokePath()
    case .number:
      let textValue = String(mark.number)
      let font = NSFont.systemFont(ofSize: (textValue.count < 3 ? 15 : 11) * scale, weight: .bold)
      let size = (textValue as NSString).size(withAttributes: [.font: font])
      let center = mark.start
      ctx.fillEllipse(in: mark.bounds)
      text(textValue, font: font, color: style.color.contrast,
           in: CGRect(x: center.x - size.width / 2, y: center.y - size.height / 2, width: ceil(size.width) + 1,
                      height: ceil(size.height) + 1), ctx: ctx)
    case .text:
      if style.textBackground == true {
        ctx.setFillColor(style.color.contrast.withAlphaComponent(0.91).cgColor)
        ctx.addPath(CGPath(roundedRect: mark.textRect.expanded(2 * scale), cornerWidth: 5 * scale,
                           cornerHeight: 5 * scale, transform: nil))
        ctx.fillPath()
      }
      text(mark.text, font: mark.font, color: style.color.color,
           in: mark.textRect.insetBy(dx: 2 * scale, dy: 2 * scale), ctx: ctx)
    case .lens:
      guard !r.isEmpty else { return }
      let lens = mark.lensRect
      ctx.stroke(r)
      if !r.intersects(lens) {
        ctx.move(to: r.contact(toward: lens.center, ellipse: false))
        ctx.addLine(to: lens.contact(toward: r.center, ellipse: true))
        ctx.strokePath()
      }
      ctx.saveGState()
      ctx.addEllipse(in: lens)
      ctx.clip()
      ctx.setFillColor(CGColor(gray: 0.12, alpha: 1))
      ctx.fill(lens)
      let z = style.zoom
      ctx.interpolationQuality = .high
      ctx.drawTopLeft(protected, in: CGRect(x: lens.midX - (r.midX - crop.minX) * z,
        y: lens.midY - (r.midY - crop.minY) * z, width: crop.width * z, height: crop.height * z))
      ctx.restoreGState()
      ctx.strokeEllipse(in: lens)
    default: break
    }
  }

  private static func arrow(in ctx: CGContext, from a: CGPoint, to b: CGPoint, width: CGFloat, heads: Int) {
    let length = a.distance(b)
    guard length > 0.01 else { return }
    let tip = min(width * 4.6, length * (heads == 2 ? 0.4 : 0.75))
    let u = CGPoint(x: (b.x - a.x) / length, y: (b.y - a.y) / length)
    func head(_ p: CGPoint, _ sign: CGFloat) -> CGPoint {
      let foot = CGPoint(x: p.x - sign * u.x * tip, y: p.y - sign * u.y * tip)
      let wing = CGPoint(x: -u.y * tip * 0.38, y: u.x * tip * 0.38)
      ctx.move(to: p)
      ctx.addLine(to: foot.adding(wing))
      ctx.addLine(to: foot.minus(wing))
      ctx.closePath()
      ctx.fillPath()
      return foot
    }
    let start = heads == 2 ? head(a, -1) : a
    let end = heads > 0 ? head(b, 1) : b
    ctx.move(to: start)
    ctx.addLine(to: end)
    ctx.strokePath()
  }

  private static func text(_ text: String, font: NSFont, color: NSColor, in rect: CGRect, ctx: CGContext) {
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: true)
    (text as NSString).draw(with: rect, options: [.usesLineFragmentOrigin, .usesFontLeading],
                            attributes: [.font: font, .foregroundColor: color])
    NSGraphicsContext.restoreGraphicsState()
  }
}
