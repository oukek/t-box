import Foundation

/// Sizes are content points. The camera, outer curves and dock are handled by the surface.
struct IslandLayout: Equatable {
  var stacks: [[String]]
  static let gap: CGFloat = 18
  static let chrome: CGFloat = 82
  static let baseWidth: CGFloat = 298
  static let monthWidth: CGFloat = 424

  static func height(_ key: String) -> CGFloat {
    switch key {
    case "native.text", "native.translate": return 126
    case "native.workspace", "native.developer": return 184
    case "native.meeting", "native.context": return 224
    case "month": return 500
    case "clock", "disk", "thermal", "memory", "rates", "tools": return 118
    case "clipboard", "camera", "prompter", "inbox": return 140
    case "jobs", "devices", "tray": return 212
    default: return 258
    }
  }

  func height(_ column: Int) -> CGFloat {
    let items = stacks[column]
    return items.reduce(CGFloat.zero) { $0 + Self.height($1) } + CGFloat(max(0, items.count - 1)) * Self.gap
  }

  var size: CGSize {
    let width = stacks.reduce(CGFloat(2)) { $0 + ($1.contains("month") ? Self.monthWidth : Self.baseWidth) }
    return CGSize(width: width, height: Self.chrome + max(258, stacks.indices.map(height).max() ?? 0))
  }

  func width(_ column: Int, available: CGFloat) -> CGFloat {
    let usable = max(0, available - 2)
    guard let wide = stacks.firstIndex(where: { $0.contains("month") }) else { return usable / 3 }
    let month = min(Self.monthWidth, max(usable / 3, usable - 476))
    return wide == column ? month : (usable - month) / 2
  }

  static func slot(_ column: Int, _ row: Int) -> String {
    row == 0 ? "column.\(column)" : "column.\(column).\(row)"
  }

  mutating func insert(_ key: String, column: Int, before anchor: String? = nil) {
    guard stacks.indices.contains(column), anchor != key else { return }
    for i in stacks.indices { stacks[i].removeAll { $0 == key } }
    let index = anchor.flatMap { stacks[column].firstIndex(of: $0) } ?? stacks[column].count
    stacks[column].insert(key, at: index)
  }
}
