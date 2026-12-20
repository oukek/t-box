import CoreGraphics
import Foundation

/// Compare narrow horizontal strips instead of keeping full-sized RGBA copies for matching.
/// The rightmost scrollbar, static headers and footers do not contribute to the match.
struct ScrollSignature {
  static let columns = 48
  let width: Int
  let height: Int
  let rows: [UInt8]

  init?(_ frame: CGImage) {
    let width = frame.width, height = frame.height
    let margin = min(28, width / 12)
    guard width >= 72, height >= 90,
          let area = frame.cropping(to: CGRect(x: margin / 2, y: 0, width: width - margin * 2, height: height)),
          let ctx = CaptureImage.context(Self.columns, height) else { return nil }
    self.width = width
    self.height = height
    ctx.interpolationQuality = .high
    ctx.draw(area, in: CGRect(x: 0, y: 0, width: Self.columns, height: height))
    guard let data = ctx.data?.assumingMemoryBound(to: UInt8.self) else { return nil }
    var result = [UInt8](repeating: 0, count: height * Self.columns)
    for row in 0..<height {
      let line = data.advanced(by: row * ctx.bytesPerRow)
      for i in 0..<Self.columns {
        let p = line.advanced(by: i * 4)
        result[row * Self.columns + i] = UInt8((Int(p[0]) * 2 + Int(p[1]) * 5 + Int(p[2])) / 8)
      }
    }
    rows = result
  }

  enum Match: Equatable {
    case same
    case aligned(offset: Int, seam: Int)
    case uncertain
  }

  func match(_ next: ScrollSignature) -> Match {
    guard width == next.width && height == next.height else { return .uncertain }
    let columns = Self.columns
    return rows.withUnsafeBufferPointer { old in
      next.rows.withUnsafeBufferPointer { new in
        @inline(__always) func deviation(_ a: Int, _ b: Int, stride: Int = 1) -> Int {
          var sum = 0, x = 0
          let aa = a * columns, bb = b * columns
          while x < columns {
            sum += abs(Int(old[aa + x]) - Int(new[bb + x]))
            x += stride
          }
          return sum * stride
        }
        let changed = (0..<height).filter { deviation($0, $0) > columns }
        guard let first = changed.first, let last = changed.last, changed.count > 3 else { return .same }
        let span = last - first + 1
        let minimum = max(32, height / 7)
        guard span > minimum + 2 else { return .uncertain }
        // Rank offsets cheaply, then verify all rows of the best candidates.
        // A match must contain enough changing content to distinguish repeated rows.
        var candidates = [(offset: Int, score: Double)]()
        for delta in 2...(span - minimum) {
          let overlap = span - delta
          var err = 0, count = 0
          let step = max(1, overlap / 64)
          for y in stride(from: first, through: last - delta, by: step) {
            err += min(deviation(y + delta, y, stride: 3), columns * 20)
            count += 1
          }
          let score = Double(err) / Double(count * columns)
          if score < 3 { candidates.append((delta, score)) }
        }
        candidates.sort { $0.score == $1.score ? $0.offset < $1.offset : $0.score < $1.score }
        var accepted = [(offset: Int, score: Double)]()
        for (delta, _) in candidates.prefix(16) {
          let overlap = span - delta
          var variation = 0, inliers = 0, error = 0, mismatched = 0
          for y in first...(last - delta) {
            let difference = deviation(y + delta, y)
            let contrast = deviation(y, y)
            if contrast > columns * 2 {
              variation += 1
              if difference <= columns * 2 && difference * 2 < contrast { inliers += 1 }
            }
            if difference > 5 * columns { mismatched += 1 }
            error += min(columns * 30, difference)
          }
          let score = Double(error) / Double(overlap * columns)
          if variation >= max(8, overlap / 35), inliers * 10 >= variation * 8,
             score < 1.65, mismatched * 20 < overlap {
            accepted.append((delta, score))
          }
        }
        accepted.sort { $0.score < $1.score }
        guard let best = accepted.first else { return .uncertain }
        // Periodic lists can match perfectly at more than one displacement.
        if accepted.dropFirst().contains(where: { abs($0.offset - best.offset) > 2 && $0.score < best.score + 0.4 }) {
          return .uncertain
        }
        let seam = first + (span - best.offset) / 2
        return .aligned(offset: best.offset, seam: seam)
      }
    }
  }
}
