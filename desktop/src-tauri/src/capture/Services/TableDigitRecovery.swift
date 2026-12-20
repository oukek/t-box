import Foundation
import Vision

/// Vision's line detector sometimes drops a single digit. Only revisit gaps in
/// numeric columns, with visible ink inside a known row. Never infer a value
/// from another row, nor use a crop that touches a privacy mark.
enum TableDigitRecovery {
  private struct Sample {
    let glyph: CGImage
    let area: CGRect
  }
  private static let tile = CGSize(width: 200, height: 70)
  private static let repeats = 4

  static func recover(_ page: RecognizedPage, image: CGImage, state: CaptureDocument.State,
                      request: VNRecognizeTextRequest) -> RecognizedPage {
    guard page.rows.count <= 1000, let anchors = page.rows.max(by: { $0.count < $1.count }),
          (2...64).contains(anchors.count) else { return page }
    let cells = page.table()
    let numeric = anchors.indices.filter { column in
      cells.contains { row in
        let value = row[column]
        return !value.isEmpty && value.allSatisfy { $0.isASCII && $0.isNumber }
      }
    }
    guard !numeric.isEmpty else { return page }
    let masks = state.marks.filter { $0.tool.privacy }.map { $0.bounds.expanded($0.scale * 3).integral }
    var samples = [Sample](), attempts = 0
    scan: for (i, row) in page.rows.enumerated() where row.count < anchors.count {
      // Skip standalone titles in multi-column tables.
      guard row.count >= min(2, anchors.count - 1) else { continue }
      let h = row.map(\.rect.height).sorted()[row.count / 2]
      guard (8...140).contains(h) else { continue }
      let y = row[0].rect.midY
      for column in numeric where cells[i][column].isEmpty {
        let x = anchors[column].rect.midX
        let left = column == 0 ? state.selection.minX : (anchors[column - 1].rect.midX + x) / 2
        let right = column + 1 == anchors.count ? state.selection.maxX : (anchors[column + 1].rect.midX + x) / 2
        let area = CGRect(x: max(left, x - 2.5 * h), y: y - 0.85 * h,
                          width: min(right, x + 2.5 * h) - max(left, x - 2.5 * h), height: 1.7 * h)
          .integral.intersection(state.selection)
        guard !area.isEmpty, !masks.contains(where: { $0.intersects(area) }),
              !row.contains(where: { $0.rect.intersects(area) }) else { continue }
        attempts += 1
        if let crop = PrivacyRenderer.render(image, crop: area, marks: state.marks, recognition: true),
           let sample = isolatedGlyph(in: crop, area: area, line: h) { samples.append(sample) }
        if attempts >= 64 || samples.count >= 24 { break scan }
      }
    }
    guard !samples.isEmpty, let batch = batch(samples) else { return page }
    do {
      try ScreenRecognition.configure(request, correction: false)
      request.minimumTextHeight = 0.008
      try VNImageRequestHandler(cgImage: batch, orientation: .up, options: [:]).perform([request])
    } catch { return page }
    var blocks = page.rows.flatMap { $0 }
    var seen = Set<Int>()
    for observation in request.results ?? [] {
      let center = (1 - observation.boundingBox.midY) * CGFloat(samples.count)
      let index = Int(center)
      guard samples.indices.contains(index), abs(center - CGFloat(index) - 0.5) < 0.23,
            let best = observation.topCandidates(1).first, best.confidence >= 0.75,
            best.string.count == repeats, let digit = best.string.first, digit.isASCII, digit.isNumber,
            best.string.allSatisfy({ $0 == digit }), seen.insert(index).inserted else { continue }
      blocks.append(RecognizedBlock(text: String(digit), rect: samples[index].area, confidence: best.confidence))
    }
    return seen.isEmpty ? page : RecognizedPage(blocks: blocks)
  }

  /// Restrict the fallback to one compact, high-contrast glyph on a flat
  /// background. An empty cell, separator, clipped glyph or picture stays empty.
  private static func isolatedGlyph(in image: CGImage, area: CGRect, line: CGFloat) -> Sample? {
    let w = image.width, h = image.height
    guard w >= 6, h >= 8, let ctx = CaptureImage.context(w, h),
          let bytes = ctx.data?.assumingMemoryBound(to: UInt8.self) else { return nil }
    ctx.draw(image, in: image.extent)
    let stride = ctx.bytesPerRow
    let r = Int(bytes[0]), g = Int(bytes[1]), b = Int(bytes[2])
    var left = w, right = 0, top = h, bottom = 0, ink = 0
    for y in 0..<h {
      for x in 0..<w {
        let p = y * stride + x * 4
        let contrast = max(abs(Int(bytes[p]) - r), abs(Int(bytes[p + 1]) - g), abs(Int(bytes[p + 2]) - b))
        guard contrast >= 58 else { continue }
        guard x > 0, x < w - 1, y > 0, y < h - 1 else { return nil }
        left = min(left, x); right = max(right, x); top = min(top, y); bottom = max(bottom, y)
        ink += 1
      }
    }
    guard ink >= 6 else { return nil }
    let width = right - left + 1, height = bottom - top + 1
    guard CGFloat(height) >= 0.40 * line, CGFloat(height) < 1.25 * line,
          width * 5 >= height, width <= height, ink * 10 >= width * height,
          ink * 10 <= 8 * width * height else { return nil }
    let box = CGRect(x: left, y: top, width: width, height: height)
    guard let glyph = image.cropping(to: box) else { return nil }
    return Sample(glyph: glyph, area: box.offsetBy(dx: area.minX, dy: area.minY))
  }

  /// Give the line detector context by repeating the *same pixels*. A single
  /// bounded Vision request reads all strips. Only four identical digits pass.
  private static func batch(_ samples: [Sample]) -> CGImage? {
    let height = tile.height * CGFloat(samples.count)
    guard let ctx = CaptureImage.context(Int(tile.width), Int(height)) else { return nil }
    ctx.topLeft(height)
    for (index, sample) in samples.enumerated() {
      let line = CGRect(x: 0, y: CGFloat(index) * tile.height, width: tile.width, height: tile.height)
      let width = 34 * sample.area.width / sample.area.height
      let step = width + 8
      ctx.setFillColor(CGColor(gray: 1, alpha: 1))
      ctx.fill(line)
      for copy in 0..<repeats {
        let x = line.midX + (CGFloat(copy) - CGFloat(repeats) / 2) * step + 4
        ctx.drawTopLeft(sample.glyph, in: CGRect(x: x, y: line.midY - 17, width: width, height: 34))
      }
    }
    return ctx.makeImage()
  }
}
