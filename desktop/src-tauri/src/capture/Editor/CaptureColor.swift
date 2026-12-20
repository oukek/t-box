import AppKit

struct CaptureColor: Codable, Equatable, Hashable {
  let rgb: Int

  init(_ rgb: Int) { self.rgb = rgb & 0xffffff }
  var red: Int { (rgb >> 16) & 255 }
  var green: Int { (rgb >> 8) & 255 }
  var blue: Int { rgb & 255 }
  var color: NSColor {
    NSColor(srgbRed: CGFloat(red) / 255, green: CGFloat(green) / 255, blue: CGFloat(blue) / 255, alpha: 1)
  }
  var contrast: NSColor { red * 299 + green * 587 + blue * 114 > 155000 ? .black : .white }
  static let palette = [0xff5648, 0xf99336, 0xffd242, 0x23bc87, 0x2584fa, 0x9259f8, 0xffffff, 0x162431].map(CaptureColor.init)

  enum Format: Int, CaseIterable {
    case hex, rgb, hsl, hsb
    var title: String { ["HEX", "RGB", "HSL", "HSB"][rawValue] }
  }

  func formatted(_ format: Format) -> String {
    if format == .hex { return String(format: "#%06X", rgb) }
    if format == .rgb { return "rgb(\(red), \(green), \(blue))" }
    let r = Double(red) / 255, g = Double(green) / 255, b = Double(blue) / 255
    let hi = max(r, g, b), lo = min(r, g, b), delta = hi - lo, light = (hi + lo) / 2
    var hue = 0.0
    if delta > 0 {
      if hi == r { hue = (g - b) / delta }
      else if hi == g { hue = 2 + (b - r) / delta }
      else { hue = 4 + (r - g) / delta }
    }
    let angle = (Int((hue * 60).rounded()) + 360) % 360
    func percent(_ value: Double) -> String { "\(Int((value * 100).rounded()))%" }
    if format == .hsb {
      return "hsb(\(angle)°, \(percent(hi == 0 ? 0 : delta / hi)), \(percent(hi)))"
    }
    return "hsl(\(angle), \(percent(delta == 0 ? 0 : delta / (1 - abs(2 * light - 1)))), \(percent(light)))"
  }
}

enum CaptureImage {
  static let sRGB = CGColorSpace(name: CGColorSpace.sRGB)!
  static let bitmap = CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue

  static func context(_ width: Int, _ height: Int) -> CGContext? {
    guard width > 0, height > 0, width <= 100_000_000 / height else { return nil }
    return CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                     space: sRGB, bitmapInfo: bitmap)
  }

  static func decode(_ data: Data) -> CGImage? {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
    return decode(source)
  }

  static func decode(_ source: CGImageSource, maxDimension: Int = .max) -> CGImage? {
    guard let info = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let w = info[kCGImagePropertyPixelWidth] as? Int, let h = info[kCGImagePropertyPixelHeight] as? Int,
          w > 0, h > 0, w <= 50_000_000 / h else { return nil }
    // Apply EXIF orientation before establishing the editor coordinate system.
    return CGImageSourceCreateThumbnailAtIndex(source, 0, [
      kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: min(maxDimension, max(w, h)), kCGImageSourceShouldCacheImmediately: true,
    ] as CFDictionary)
  }

  static func png(_ image: CGImage) -> Data? {
    let data = NSMutableData()
    guard let writer = CGImageDestinationCreateWithData(data, "public.png" as CFString, 1, nil) else { return nil }
    CGImageDestinationAddImage(writer, image, nil)
    return CGImageDestinationFinalize(writer) ? data as Data : nil
  }
}

extension CGImage {
  var extent: CGRect { CGRect(x: 0, y: 0, width: width, height: height) }

  func pixel(at p: CGPoint) -> CaptureColor? {
    guard extent.contains(p), let context = CaptureImage.context(1, 1),
          let sample = cropping(to: CGRect(x: floor(p.x), y: floor(p.y), width: 1, height: 1)),
          let data = context.data?.assumingMemoryBound(to: UInt8.self) else { return nil }
    context.setFillColor(NSColor.white.cgColor)
    context.fill(CGRect(x: 0, y: 0, width: 1, height: 1))
    context.draw(sample, in: sample.extent)
    return CaptureColor(Int(data[0]) << 16 | Int(data[1]) << 8 | Int(data[2]))
  }
}

extension CGContext {
  func topLeft(_ height: CGFloat) {
    translateBy(x: 0, y: height)
    scaleBy(x: 1, y: -1)
  }

  func drawTopLeft(_ image: CGImage, in rect: CGRect) {
    saveGState()
    translateBy(x: rect.minX, y: rect.maxY)
    scaleBy(x: 1, y: -1)
    draw(image, in: CGRect(origin: .zero, size: rect.size))
    restoreGState()
  }
}
