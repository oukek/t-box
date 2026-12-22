import Foundation
import ImageIO
import CoreGraphics

/// Local perceptual comparison. A contrast hash limits the candidate set.
/// Then check aspect, average color and pixel differences against the group's
/// representative. Similarity is only a suggestion, never deletion authority.
struct MacImagePrint {
  let hash: UInt64
  let ratio: Double
  let area: Int
  let samples: [UInt8]

  static func read(_ image: CGImage, area: Int? = nil) -> Self? {
    guard image.height > 0 else { return nil }
    var pixels = [UInt8](repeating: 0, count: 9 * 8 * 4)
    let ok = pixels.withUnsafeMutableBytes { ptr -> Bool in
      guard let ctx = CGContext(data: ptr.baseAddress, width: 9, height: 8, bitsPerComponent: 8, bytesPerRow: 36,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue)
      else { return false }
      ctx.interpolationQuality = .high
      ctx.setFillColor(gray: 1, alpha: 1)
      ctx.fill(CGRect(x: 0, y: 0, width: 9, height: 8))
      ctx.draw(image, in: CGRect(x: 0, y: 0, width: 9, height: 8))
      return true
    }
    guard ok else { return nil }
    func luma(_ i: Int) -> Int { Int(pixels[i]) * 3 + Int(pixels[i + 1]) * 6 + Int(pixels[i + 2]) }
    var hash: UInt64 = 0
    for y in 0..<8 {
      for x in 0..<8 {
        let i = (9 * y + x) * 4
        if luma(i) > luma(i + 4) + 10 { hash |= UInt64(1) << (y * 8 + x) }
      }
    }
    return Self(hash: hash, ratio: Double(image.width) / Double(image.height), area: area ?? image.width * image.height, samples: pixels)
  }

  func near(_ other: Self) -> Bool {
    guard (hash ^ other.hash).nonzeroBitCount <= 6, abs(ratio / other.ratio - 1) < 0.08,
          samples.count == other.samples.count, !samples.isEmpty else { return false }
    var delta = 0
    for i in samples.indices {
      delta += abs(Int(samples[i]) - Int(other.samples[i]))
      if delta > 72 * 3 * 17 { return false }
    }
    return true
  }

  static func thumbnail(_ url: URL, edge: Int) -> (image: CGImage, area: Int)? {
    let options = [kCGImageSourceShouldCache: false] as CFDictionary
    guard let source = CGImageSourceCreateWithURL(url as CFURL, options),
      let meta = CGImageSourceCopyPropertiesAtIndex(source, 0, options) as? [CFString: Any],
      let width = meta[kCGImagePropertyPixelWidth] as? Int, let height = meta[kCGImagePropertyPixelHeight] as? Int,
      (1...100_000).contains(width), (1...100_000).contains(height),
      let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, [
        kCGImageSourceThumbnailMaxPixelSize: edge, kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceShouldCacheImmediately: true,
      ] as CFDictionary) else { return nil }
    return (thumbnail, width * height)
  }
}

struct MacSimilar {
  private var representatives = [MacImagePrint]()
  private var table = [Int: [Int]]()
  private(set) var groups: [[Int]] = []

  mutating func add(_ image: MacImagePrint, at index: Int) {
    // With at most six changed bits, at least two full octets still match.
    var counts = [Int: Int]()
    let keys = (0..<8).map { Int((image.hash >> ($0 * 8)) & 255) | ($0 << 8) }
    for key in keys {
      for i in table[key] ?? [] {
        counts[i, default: 0] += 1
        if counts[i] == 2 && image.near(representatives[i]) {
          groups[i].append(index)
          return
        }
      }
    }
    let group = representatives.count
    representatives.append(image)
    groups.append([index])
    for key in keys { table[key, default: []].append(group) }
  }

  static func local(_ files: [MacItem], job: MacScanJob) throws -> [MacItem] {
    var index = MacSimilar()
    var records = files
    job.progress.stage = "在本机比较照片"
    job.progress.total = files.count
    for (i, item) in files.enumerated() {
      try job.tick()
      defer { job.progress.completed += 1 }
      guard let signature = autoreleasepool(invoking: { () -> MacImagePrint? in
        guard item.unchanged, let thumbnail = MacImagePrint.thumbnail(item.url, edge: 128) else { return nil }
        return MacImagePrint.read(thumbnail.image, area: thumbnail.area)
      }) else {
        // ImageIO can fail both for unsupported formats and access denial.
        // Check only the failed file and never follow a replaced symlink.
        let fd = open(item.id, O_RDONLY | O_CLOEXEC | O_NONBLOCK | O_NOFOLLOW)
        if fd < 0 {
          let code = errno
          job.progress.skip(NSError(domain: NSPOSIXErrorDomain, code: Int(code)), at: item.url, otherwise: "部分图片无法读取")
        } else {
          close(fd)
          job.progress.skip("部分图片已变化或格式不受支持")
        }
        continue
      }
      records[i].pixelCount = signature.area
      index.add(signature, at: i)
    }
    var result = [MacItem]()
    for (number, group) in index.groups.filter({ $0.count > 1 }).enumerated() {
      let ordered = group.map { records[$0] }.sorted {
        $0.pixelCount == $1.pixelCount ? $0.bytes > $1.bytes : $0.pixelCount > $1.pixelCount
      }
      for (i, var item) in ordered.enumerated() {
        item.group = "相似组 \(number + 1)"
        item.detail = (i == 0 ? "建议保留 · " : "") + String(format: "%.1f MP", Double(item.pixelCount) / 1e6)
        item.suggested = i != 0
        result.append(item)
      }
    }
    return result
  }
}

