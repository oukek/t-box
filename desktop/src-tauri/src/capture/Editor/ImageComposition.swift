import AppKit
import ImageIO

/// A prepared crop contains privacy masks and annotations, never the screen behind it.
/// Imported files are decoded once using their EXIF orientation. Paths and metadata
/// are discarded and cannot be attached to the resulting bitmap.
struct CompositionItem: Identifiable {
  let id = UUID()
  let image: CGImage
  let name: String
  var pixels: Int { image.width * image.height }

  static let limit = 16
  static let pixelBudget = 50_000_000

  static func load(_ urls: [URL], addingTo existing: [CompositionItem]) throws -> [CompositionItem] {
    guard !urls.isEmpty, existing.count + urls.count <= limit else { throw CaptureFailure("一次最多拼接 16 张图片。") }
    var remaining = pixelBudget - existing.reduce(0) { $0 + $1.pixels }
    return try urls.map { url in
      try Task.checkCancellation()
      let access = url.startAccessingSecurityScopedResource()
      defer { if access { url.stopAccessingSecurityScopedResource() } }
      guard url.isFileURL,
            let info = try? url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]),
            info.isRegularFile == true, let size = info.fileSize, size > 0, size <= 80 * 1024 * 1024,
            let source = CGImageSourceCreateWithURL(url as CFURL, nil),
            let attributes = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
            let w = attributes[kCGImagePropertyPixelWidth] as? Int, let h = attributes[kCGImagePropertyPixelHeight] as? Int,
            w > 0, h > 0 else { throw CaptureFailure("无法打开所选图片。请使用有效的图片文件，单张不超过 80 MB。") }
      guard w <= remaining / h else { throw CaptureFailure("原图超过 5000 万像素，请减少图片数量或先裁剪。") }
      guard let image = CaptureImage.decode(source), image.width <= remaining / image.height else {
        throw CaptureFailure("无法读取图片，请尝试选择其他文件。")
      }
      remaining -= image.width * image.height
      return CompositionItem(image: image, name: url.lastPathComponent)
    }
  }
}

struct ImageComposition: Equatable {
  enum Layout: String, CaseIterable { case vertical = "纵向", horizontal = "横向", grid = "网格" }
  enum Alignment: String, CaseIterable { case start = "起始", center = "居中", end = "末尾" }
  enum Backdrop: String, CaseIterable {
    case clear = "透明", paper = "白色", ink = "墨色", mist = "薄荷", sky = "云霞", dusk = "暮色"

    var colors: [CaptureColor] {
      switch self {
      case .clear: return []
      case .paper: return [CaptureColor(0xffffff)]
      case .ink: return [CaptureColor(0x162431)]
      case .mist: return [0xd6f6eb, 0x78c5cd, 0x5b85bf].map(CaptureColor.init)
      case .sky: return [0xffd5b6, 0xe4c5eb, 0x8b9bea].map(CaptureColor.init)
      case .dusk: return [0x484883, 0x252749, 0x15354c].map(CaptureColor.init)
      }
    }
  }

  var layout = Layout.vertical
  var columns = 2
  var alignment = Alignment.center
  var gap = 0
  var padding = 0
  var radius = 0
  var shadow = false
  var backdrop = Backdrop.clear

  static var framed: Self { Self(padding: 64, radius: 24, shadow: true, backdrop: .mist) }

  struct Plan {
    let size: CGSize
    let frames: [CGRect]
    var label: String { "\(Int(size.width)) × \(Int(size.height)) px" }
  }

  /// All layout decisions are made at full resolution. Preview scales the exact
  /// same plan. Final output never upscales, resamples or crops an input to fit.
  func plan(_ items: [CompositionItem]) throws -> Plan {
    guard (1...CompositionItem.limit).contains(items.count),
          (0...256).contains(gap), (0...512).contains(padding), (1...16).contains(columns) else {
      throw CaptureFailure("请检查图片数量和间距。")
    }
    let cols = layout == .vertical ? 1 : layout == .horizontal ? items.count : min(items.count, columns)
    let rows = (items.count + cols - 1) / cols
    var widths = [Int](repeating: 0, count: cols), heights = [Int](repeating: 0, count: rows)
    for (i, item) in items.enumerated() {
      widths[i % cols] = max(widths[i % cols], item.image.width)
      heights[i / cols] = max(heights[i / cols], item.image.height)
    }
    let w = widths.reduce(padding * 2, +) + (cols - 1) * gap
    let h = heights.reduce(padding * 2, +) + (rows - 1) * gap
    guard h > 0, w > 0, max(w, h) <= 65535, w <= CompositionItem.pixelBudget / h else {
      throw CaptureFailure("成图过大，请减少图片、留白或调整排列方向。")
    }
    func offset(_ positions: [Int], _ slot: Int, _ length: Int) -> Int {
      let remainder = positions[slot] - length
      let inset = alignment == .start ? 0 : alignment == .end ? remainder : remainder / 2
      return padding + positions.prefix(slot).reduce(0, +) + slot * gap + inset
    }
    let frames = items.enumerated().map { i, item in
      CGRect(x: offset(widths, i % cols, item.image.width), y: offset(heights, i / cols, item.image.height),
             width: item.image.width, height: item.image.height)
    }
    return Plan(size: CGSize(width: w, height: h), frames: frames)
  }

  func render(_ items: [CompositionItem], previewLimit: CGFloat? = nil) throws -> CGImage {
    let layout = try plan(items), size = layout.size
    let scale = min(1, (previewLimit ?? max(size.width, size.height)) / max(size.width, size.height))
    guard let context = CaptureImage.context(Int(ceil(size.width * scale)), Int(ceil(size.height * scale))) else {
      throw CaptureFailure("可用内存不足，请减少图片数量。")
    }
    context.topLeft(CGFloat(context.height))
    context.scaleBy(x: scale, y: scale)
    context.interpolationQuality = scale < 1 ? .high : .none
    let colors = backdrop.colors.map { $0.color.cgColor }
    if colors.count == 1 {
      context.setFillColor(colors[0])
      context.fill(CGRect(origin: .zero, size: size))
    } else if colors.count > 1, let gradient = CGGradient(colorsSpace: CaptureImage.sRGB, colors: colors as CFArray, locations: nil) {
      context.drawLinearGradient(gradient, start: .zero, end: CGPoint(x: size.width, y: size.height), options: [])
    }
    for (item, rect) in zip(items, layout.frames) {
      try Task.checkCancellation()
      let corner = min(CGFloat(radius), rect.width / 2, rect.height / 2)
      context.saveGState()
      if shadow && padding > 0 {
        let blur = min(26, CGFloat(padding) / 2) * scale
        context.setShadow(offset: CGSize(width: 0, height: -blur * 0.4), blur: blur, color: CGColor(gray: 0, alpha: 0.32))
        // Group the clipped image so transparent pixels stay transparent.
        context.beginTransparencyLayer(auxiliaryInfo: nil)
      }
      if corner > 0 {
        context.addPath(CGPath(roundedRect: rect, cornerWidth: corner, cornerHeight: corner, transform: nil))
        context.clip()
      }
      context.drawTopLeft(item.image, in: rect)
      if shadow && padding > 0 { context.endTransparencyLayer() }
      context.restoreGState()
    }
    guard let output = context.makeImage() else { throw CaptureFailure("无法生成图片，请缩小选区。") }
    return output
  }
}
