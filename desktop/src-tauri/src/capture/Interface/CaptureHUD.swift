import AppKit

@available(macOS 12, *)
enum CaptureHUD {
  static let ink = NSColor(srgbRed: 0.075, green: 0.133, blue: 0.19, alpha: 0.97)
  static let mint = NSColor(srgbRed: 0.52, green: 0.93, blue: 0.83, alpha: 1)

  private static func text(_ text: String, at p: CGPoint, size: CGFloat = 11, color: NSColor = .white) {
    (text as NSString).draw(at: p, withAttributes: [
      .foregroundColor: color, .font: NSFont.monospacedSystemFont(ofSize: size, weight: .medium),
    ])
  }

  static func panel(_ rect: CGRect, in ctx: CGContext, radius: CGFloat = 12) {
    ctx.saveGState()
    ctx.setShadow(offset: CGSize(width: 0, height: -5), blur: 18, color: CGColor(gray: 0, alpha: 0.28))
    ctx.addPath(CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil))
    ctx.setFillColor(ink.cgColor)
    ctx.setLineWidth(1)
    ctx.setStrokeColor(CGColor(gray: 1, alpha: 0.22))
    ctx.drawPath(using: .fillStroke)
    ctx.restoreGState()
  }

  static func outline(_ rect: CGRect, in ctx: CGContext, handles: Bool, dotted: Bool = false) {
    ctx.saveGState()
    ctx.setLineWidth(1)
    ctx.setStrokeColor(CaptureTheme.teal.cgColor)
    if dotted { ctx.setLineDash(phase: 0, lengths: [4, 3]) }
    ctx.stroke(rect)
    if handles {
      ctx.setLineDash(phase: 0, lengths: [])
      ctx.setFillColor(CGColor(gray: 1, alpha: 1))
      for edge in ResizeHandle.allCases {
        if (edge.x == 0.5 && rect.width < 32) || (edge.y == 0.5 && rect.height < 32) { continue }
        ctx.addEllipse(in: CGRect(origin: edge.point(in: rect), size: .zero).expanded(dotted ? 3 : 4))
        ctx.drawPath(using: .fillStroke)
      }
    }
    ctx.restoreGState()
  }

  static func sizeBadge(_ crop: CGRect, screenRect: CGRect, safe: CGRect, window: String?, in ctx: CGContext) {
    let value = (window.map { String($0.prefix(24)) + "   " } ?? "") + "\(Int(crop.width)) × \(Int(crop.height)) px"
    let width = (value as NSString).size(withAttributes: [.font: NSFont.monospacedSystemFont(ofSize: 12, weight: .medium)]).width + 22
    let y = screenRect.minY - 34 < safe.minY ? screenRect.minY + 9 : screenRect.minY - 34
    let rect = CGRect(x: screenRect.minX, y: y, width: width, height: 26).placed(in: safe)
    panel(rect, in: ctx, radius: 7)
    text(value, at: CGPoint(x: rect.minX + 11, y: rect.minY + 5), size: 12)
  }

  static func loupeRect(at sample: CGPoint, geometry g: CaptureGeometry, compact: Bool,
                        inset: CGRect, avoid: CGRect?) -> CGRect {
    let center = g.viewPoint(sample.adding(CGPoint(x: 0.5, y: 0.5)))
    let full = CGRect(x: 0, y: 0, width: 230, height: compact ? 174 : 281)
    var options = [CGRect]()
    for dx in [CGFloat(22), -full.width - 22] {
      for dy in [CGFloat(22), -full.height - 22] {
        let r = full.offsetBy(dx: center.x + dx, dy: center.y + dy).placed(in: inset)
        if !r.expanded(8).contains(center) { options.append(r) }
      }
    }
    return options.first { rect in !(avoid?.intersects(rect) ?? false) } ?? options.first ?? full.placed(in: inset)
  }

  static func loupe(at sample: CGPoint, geometry g: CaptureGeometry, image: CGImage, compact: Bool,
                    format: CaptureColor.Format, inset: CGRect, avoid: CGRect?, in ctx: CGContext) {
    let center = g.viewPoint(sample.adding(CGPoint(x: 0.5, y: 0.5)))
    let frame = loupeRect(at: sample, geometry: g, compact: compact, inset: inset, avoid: avoid)
    let full = CGRect(origin: .zero, size: frame.size)
    guard let value = image.pixel(at: sample) else { return }
    ctx.saveGState()
    ctx.setLineWidth(3)
    ctx.setStrokeColor(CGColor(gray: 0, alpha: 0.85))
    let path = CGMutablePath()
    path.move(to: CGPoint(x: center.x - 11, y: center.y))
    path.addLine(to: CGPoint(x: center.x + 11, y: center.y))
    path.move(to: CGPoint(x: center.x, y: center.y - 11))
    path.addLine(to: CGPoint(x: center.x, y: center.y + 11))
    ctx.addPath(path)
    ctx.strokePath()
    ctx.setLineWidth(1)
    ctx.setStrokeColor(CGColor(gray: 1, alpha: 1))
    ctx.addPath(path)
    ctx.strokePath()
    ctx.translateBy(x: frame.minX, y: frame.minY)
    panel(full, in: ctx, radius: 15)
    let cell: CGFloat = 14, box = CGRect(x: 10, y: 10, width: 210, height: 126)
    let tile = CGRect(x: sample.x - 7, y: sample.y - 4, width: 15, height: 9)
    let valid = tile.intersection(image.extent)
    ctx.saveGState()
    ctx.addPath(CGPath(roundedRect: box, cornerWidth: 8, cornerHeight: 8, transform: nil))
    ctx.clip()
    if let pixels = image.cropping(to: valid) {
      ctx.interpolationQuality = .none
      ctx.drawTopLeft(pixels, in: CGRect(x: box.minX + (valid.minX - tile.minX) * cell,
        y: box.minY + (valid.minY - tile.minY) * cell, width: cell * valid.width, height: cell * valid.height))
    }
    ctx.setStrokeColor(CGColor(gray: 1, alpha: 0.18))
    ctx.setLineWidth(0.5)
    for x in 1..<15 {
      let px = box.minX + CGFloat(x) * cell
      ctx.move(to: CGPoint(x: px, y: box.minY))
      ctx.addLine(to: CGPoint(x: px, y: box.maxY))
    }
    for y in 1..<9 {
      let py = box.minY + CGFloat(y) * cell
      ctx.move(to: CGPoint(x: box.minX, y: py))
      ctx.addLine(to: CGPoint(x: box.maxX, y: py))
    }
    ctx.strokePath()
    let marker = CGRect(origin: box.center, size: .zero).expanded(cell / 2)
    ctx.setStrokeColor(CGColor(gray: 0, alpha: 1))
    ctx.stroke(marker, width: 3)
    ctx.setStrokeColor(CGColor(gray: 1, alpha: 1))
    ctx.stroke(marker, width: 1.5)
    ctx.restoreGState()
    ctx.addPath(CGPath(roundedRect: CGRect(x: 13, y: 145, width: 19, height: 19), cornerWidth: 5, cornerHeight: 5, transform: nil))
    ctx.setStrokeColor(CGColor(gray: 1, alpha: 0.5))
    ctx.setFillColor(value.color.cgColor)
    ctx.drawPath(using: .fillStroke)
    text("X \(Int(sample.x))  Y \(Int(sample.y))", at: CGPoint(x: 40, y: 148))
    text(compact ? value.formatted(.hex) : String(format: "%.1f×", g.sx), at: CGPoint(x: compact ? 167 : 187, y: 148))
    if !compact {
      for f in CaptureColor.Format.allCases {
        let y = 180 + CGFloat(f.rawValue) * 24
        let color: NSColor = f == format ? mint : .white
        text(f.title, at: CGPoint(x: 14, y: y), color: color)
        var string = value.formatted(f)
        if f != .hex { string = String(string.dropFirst(4).dropLast()) }
        text(string, at: CGPoint(x: 57, y: y), color: color)
        text(String(f.rawValue + 1), at: CGPoint(x: 205, y: y), color: color)
      }
    }
    ctx.restoreGState()
  }
}
