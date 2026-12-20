import AppKit

/// App-provided descriptors only. The menu renderer never resolves an application by its name or ID.
struct MenuPresentation: Decodable, Equatable {
  struct Entry: Decodable, Equatable, Identifiable {
    let id: String
    let appId: String
    let name: String
  }

  struct Title: Decodable, Equatable {
    let format: String?
    let text: String?
  }

  let panels: [Entry]
  let selected: String?
  let icon: Bool
  let titles: [Title]
  static let empty = Self(panels: [], selected: nil, icon: true, titles: [])

  private static func validFormat(_ format: String) -> Bool {
    guard !format.isEmpty, format.utf16.count <= 24, format.allSatisfy({ "yMdEHms年日月 :./-".contains($0) }) else {
      return false
    }
    var previous: Character?, tokens: [String] = []
    for char in format {
      if "yMdEHms".contains(char) {
        if previous == char { tokens[tokens.count - 1].append(char) }
        else { tokens.append(String(char)) }
      }
      previous = char
    }
    let supported: Set = ["yyyy", "M", "MM", "d", "dd", "EEE", "HH", "mm", "ss"]
    return !tokens.isEmpty && tokens.allSatisfy(supported.contains)
  }

  static func decode(_ input: Any?) -> Self {
    guard let raw = input as? [String: Any], JSONSerialization.isValidJSONObject(raw),
      let data = try? JSONSerialization.data(withJSONObject: raw), data.count <= 64 * 1024,
      let result = try? JSONDecoder().decode(Self.self, from: data),
      result.titles.count <= 3, result.panels.count <= 128,
      Set(result.panels.map(\.id)).count == result.panels.count,
      Set(result.panels.map(\.appId)).count == result.panels.count,
      result.panels.allSatisfy({ !$0.id.isEmpty && $0.id.count <= 100 && !$0.name.isEmpty &&
        $0.name.count <= 120 && $0.appId.range(of: #"^[a-zA-Z0-9_.-]{1,80}$"#, options: .regularExpression) != nil }),
      (result.panels.isEmpty && result.selected == nil) || result.panels.contains(where: { $0.id == result.selected }),
      result.titles.allSatisfy({ title in
        if let text = title.text {
          return title.format == nil && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && text.utf16.count <= 12 &&
            text.unicodeScalars.allSatisfy { !CharacterSet.controlCharacters.union(.newlines).contains($0) }
        }
        return title.format.map(validFormat) == true
      }) else { return .empty }
    return result
  }
}

@MainActor
final class MenuStatusDisplay {
  private var timer: Timer?
  private weak var item: NSStatusItem?
  private var config: MenuPresentation = .empty
  private var labels: [(Date) -> String] = []
  private(set) var interval: TimeInterval?
  private let artwork = NSImage(systemSymbolName: "ferry.fill", accessibilityDescription: "方舟快捷中心")
    ?? NSImage(systemSymbolName: "square.grid.2x2.fill", accessibilityDescription: "方舟快捷中心")

  deinit { timer?.invalidate() }

  func apply(_ value: MenuPresentation, to item: NSStatusItem?, force: Bool = false) {
    guard force || self.item !== item || (item == nil && timer != nil) ||
      config.titles != value.titles || config.icon != value.icon else { return }
    timer?.invalidate()
    timer = nil
    interval = nil
    self.item = item
    config = value
    labels = []
    guard item != nil else { return }
    for label in value.titles {
      if let text = label.text { labels.append({ _ in text }); continue }
      guard let format = label.format else { continue }
      let formatter = DateFormatter()
      formatter.locale = Locale(identifier: "zh_CN")
      formatter.calendar = Calendar(identifier: .gregorian)
      formatter.timeZone = .autoupdatingCurrent
      formatter.dateFormat = format
      labels.append(formatter.string(from:))
      // Date-only labels update on the existing macOS day / zone / clock notifications.
      guard format.contains(where: { "Hms".contains($0) }) else { continue }
      let cadence: TimeInterval = format.contains("s") ? 1 : 60
      interval = min(interval ?? cadence, cadence)
    }
    update(Date())
    guard let interval else { return }
    let next = (floor(Date().timeIntervalSince1970 / interval) + 1) * interval
    let timer = Timer(fire: Date(timeIntervalSince1970: next), interval: interval, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated { self?.update(Date()) }
    }
    timer.tolerance = interval == 1 ? 0.05 : 0.25
    RunLoop.main.add(timer, forMode: .common)
    self.timer = timer
  }

  func update(_ date: Date) {
    guard let item, let button = item.button else { return }
    let text = String(labels.map { $0(date) }.joined(separator: "  ").prefix(40))
    let showIcon = config.icon || text.isEmpty
    item.length = text.isEmpty ? NSStatusItem.squareLength : NSStatusItem.variableLength
    button.image = showIcon ? artwork : nil
    button.imagePosition = text.isEmpty ? .imageOnly : showIcon ? .imageLeading : .noImage
    button.font = .monospacedDigitSystemFont(ofSize: 13, weight: .medium)
    button.title = text.isEmpty ? "" : (showIcon ? " " : "") + text
    button.setAccessibilityLabel(["方舟快捷中心", text].joined(separator: " "))
  }
}
