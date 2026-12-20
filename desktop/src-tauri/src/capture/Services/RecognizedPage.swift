import Foundation

struct RecognizedBlock: Equatable {
  let text: String
  let rect: CGRect
  var confidence: Float = 1
}

/// Vision may enumerate an entire column before the adjacent values.
/// Work in the same top-left, physical pixel coordinates as the editor.
struct RecognizedPage {
  let rows: [[RecognizedBlock]]
  var text: String { rows.map { $0.map(\.text).joined(separator: "  ") }.joined(separator: "\n") }

  init(blocks: [RecognizedBlock]) {
    var grouped = [[RecognizedBlock]]()
    for word in blocks.sorted(by: { $0.rect.midY < $1.rect.midY }) {
      if let first = grouped.last?.first,
         abs(first.rect.midY - word.rect.midY) <= max(first.rect.height, word.rect.height) * 0.46 {
        grouped[grouped.count - 1].append(word)
      } else { grouped.append([word]) }
    }
    rows = grouped.map { $0.sorted { $0.rect.minX < $1.rect.minX } }
  }

  /// Use the densest row for initial column anchors. A missing cell must not
  /// shift later values left. Where OCR returned a single line, allow tab/space-separated columns.
  func table() -> [[String]] {
    guard let reference = rows.max(by: { $0.count < $1.count }), !reference.isEmpty else { return [] }
    if reference.count == 1 {
      let split = rows.map { row in
        row[0].text.replacingOccurrences(of: #"\s{2,}|\t"#, with: "\t", options: .regularExpression)
          .components(separatedBy: "\t")
      }
      let width = split.map(\.count).max() ?? 0
      return split.map { $0 + Array(repeating: "", count: width - $0.count) }
    }
    let anchors = reference.map { $0.rect.midX }
    return rows.map { row in
      if row.count == reference.count { return row.map(\.text) }
      var values = [String](repeating: "", count: anchors.count)
      var minimum = 0
      for (index, word) in row.enumerated() {
        let last = anchors.count - (row.count - index)
        let nearest = (minimum...last).min { abs(word.rect.midX - anchors[$0]) < abs(word.rect.midX - anchors[$1]) } ?? minimum
        values[nearest] = word.text
        minimum = nearest + 1
      }
      return values
    }
  }

  var sensitive: [SensitiveRegion] {
    var matches = [SensitiveRegion]()
    for row in rows {
      var index = 0
      while index < row.count {
        var sample = "", area = CGRect.null
        var match: (SensitiveRegion, Int)?
        // A card number often occupies four separate OCR boxes.
        for i in index..<min(index + 8, row.count) {
          let block = row[i]
          if i > index, block.rect.minX - area.maxX > max(24, block.rect.height * 2.2) { break }
          sample += block.text
          area = area.union(block.rect)
          if let kind = SensitiveRegion.classify(sample) {
            if i > index, SensitiveRegion.classify(block.text) == kind { break }
            match = (SensitiveRegion(kind: kind, rect: area.expanded(max(3, area.height * 0.18)).integral), i)
            // Include an email suffix or the last group of a card number, but not unrelated text.
            if i + 1 == row.count || !SensitiveRegion.isContinuation(row[i + 1].text, kind) { break }
          }
        }
        if let (region, last) = match { matches.append(region); index = last + 1 }
        else { index += 1 }
      }
    }
    return matches
  }
}

struct SensitiveRegion: Equatable {
  enum Kind: String, CaseIterable {
    case phone = "手机号", email = "邮箱", identity = "身份证", bank = "银行卡号"
  }
  let kind: Kind
  let rect: CGRect

  static func isContinuation(_ text: String, _ kind: Kind) -> Bool {
    switch kind {
    case .email: return text.hasPrefix(".") || text.hasPrefix("。")
    case .bank, .identity, .phone: return text.range(of: #"^[\d\s-]{1,6}[xX]?$"#, options: .regularExpression) != nil
    }
  }

  static func classify(_ value: String) -> Kind? {
    let normalized = value.precomposedStringWithCompatibilityMapping
      .replacingOccurrences(of: #"[\s\u200B]+"#, with: "", options: .regularExpression)
      .replacingOccurrences(of: "。", with: ".")
    if normalized.range(of: #"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}"#, options: .regularExpression) != nil { return .email }
    let numbers = normalized.replacingOccurrences(of: "-", with: "")
    if numbers.range(of: #"(?<!\d)\d{6}(?:18|19|20)\d{2}[01]\d[0-3]\d\d{3}[\dXx](?!\d)"#, options: .regularExpression) != nil { return .identity }
    if numbers.range(of: #"(?<!\d)(?:\+?86)?1[3-9]\d{9}(?!\d)"#, options: .regularExpression) != nil { return .phone }
    if numbers.range(of: #"(?<!\d)\d{13,19}(?!\d)"#, options: .regularExpression) != nil { return .bank }
    return nil
  }
}

extension CaptureDocument {
  /// One transaction, no raw OCR strings in annotations or history.
  func redact(_ regions: [SensitiveRegion]) {
    begin()
    use(.select)
    for region in regions {
      let area = region.rect.intersection(selection)
      guard !area.isEmpty else { continue }
      let mark = CaptureMark(tool: .cover, style: .initial(.cover), scale: scale, start: area.origin,
                             end: CGPoint(x: area.maxX, y: area.maxY))
      append(mark)
    }
    selected = nil
    commit()
  }
}
