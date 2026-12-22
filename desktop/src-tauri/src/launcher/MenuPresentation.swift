import AppKit
import Combine

/// App and native descriptors use distinct namespaces. Only the native provider can declare a gauge.
struct MenuPresentation: Decodable, Equatable {
  struct Entry: Decodable, Equatable, Identifiable {
    let id: String
    let appId: String
    let name: String
  }

  struct Title: Decodable, Equatable {
    let format: String?
    let text: String?
    let metric: MacGauge?
    let appId: String?
    var standalone: Bool?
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
      result.titles.count <= 7, result.panels.count <= 129,
      Set(result.panels.map(\.id)).count == result.panels.count,
      Set(result.panels.map(\.appId)).count == result.panels.count,
      result.panels.allSatisfy({ !$0.id.isEmpty && $0.id.count <= 100 && !$0.name.isEmpty &&
        $0.name.count <= 120 && validProvider($0) }),
      (result.panels.isEmpty && result.selected == nil) || result.panels.contains(where: { $0.id == result.selected }),
      result.titles.allSatisfy({ title in
        if title.metric != nil {
          return title.appId == MacTool.monitor.provider && title.format == nil && title.text == nil
        }
        if let text = title.text {
          return title.format == nil && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && text.utf16.count <= 12 &&
            text.unicodeScalars.allSatisfy { !CharacterSet.controlCharacters.union(.newlines).contains($0) }
        }
        return title.format.map(validFormat) == true
      }) else { return .empty }
    return result
  }

  private static func validProvider(_ entry: Entry) -> Bool {
    if entry.id.hasPrefix("machine:") || entry.appId.hasPrefix("@") {
      return entry.id == MacTool.monitor.id && entry.appId == MacTool.monitor.provider
    }
    return entry.appId.range(of: #"^[a-zA-Z0-9_.-]{1,80}$"#, options: .regularExpression) != nil
  }
}

@MainActor
final class MenuStatusDisplay {
  private var timer: Timer?
  private weak var item: NSStatusItem?
  private var config: MenuPresentation = .empty
  private var labels: [(Date, MacSnapshot) -> MenuBarReadout] = []
  private var rendered: [MenuBarReadout]?
  private var starts: [CGFloat] = []

  func regions(in bounds: CGRect) -> [CGRect] {
    guard !starts.isEmpty, let image = item?.button?.image else { return [] }
    let origin = bounds.midX - image.size.width / 2
    let edges = starts.map { $0 < 0 ? bounds.minX : origin + $0 } + [bounds.maxX]
    return zip(edges, edges.dropFirst()).map { x, end in
      CGRect(x: x, y: bounds.minY, width: end - x, height: bounds.height)
    }
  }

  private let performance: MacPerformance
  private let observer = UUID()
  private var subscription: AnyCancellable?
  private var readings = MacSnapshot()
  private(set) var interval: TimeInterval?
  private let artwork = NSImage(systemSymbolName: "ferry.fill", accessibilityDescription: "方舟快捷中心")
    ?? NSImage(systemSymbolName: "square.grid.2x2.fill", accessibilityDescription: "方舟快捷中心")

  init(performance: MacPerformance? = nil) { self.performance = performance ?? MacPerformance() }

  deinit {
    timer?.invalidate()
    let observer = observer
    Task { @MainActor [performance] in performance.listen(observer, nil) }
  }

  func apply(_ value: MenuPresentation, to item: NSStatusItem?, force: Bool = false) {
    guard force || self.item !== item || (item == nil && timer != nil) ||
      config.titles != value.titles || config.icon != value.icon else { return }
    timer?.invalidate()
    subscription = nil
    performance.listen(observer, nil)
    readings = MacSnapshot()
    timer = nil
    interval = nil
    self.item = item
    config = value
    labels = []
    rendered = nil
    starts = []
    guard item != nil else { return }
    for label in value.titles {
      if let metric = label.metric { labels.append({ _, snapshot in MenuBarReadout(metric, snapshot) }); continue }
      if let text = label.text { labels.append({ _, _ in .text(text) }); continue }
      guard let format = label.format else { continue }
      let formatter = DateFormatter()
      formatter.locale = Locale(identifier: "zh_CN")
      formatter.calendar = Calendar(identifier: .gregorian)
      formatter.timeZone = .autoupdatingCurrent
      formatter.dateFormat = format
      labels.append({ date, _ in .text(formatter.string(from: date)) })
      // Date-only labels update on the existing macOS day / zone / clock notifications.
      guard format.contains(where: { "Hms".contains($0) }) else { continue }
      let cadence: TimeInterval = format.contains("s") ? 1 : 60
      interval = min(interval ?? cadence, cadence)
    }
    let metrics = Set(value.titles.compactMap(\.metric))
    if !metrics.isEmpty {
      performance.listen(observer, .init(gauges: metrics))
      subscription = performance.$snapshot.sink { [weak self] value in
        guard let self else { return }
        self.readings = value
        self.readings.apps = []
        self.readings.history = []
        self.update(Date())
      }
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
    let fields = labels.map { $0(date, readings) }
    guard fields != rendered else { return }
    rendered = fields
    let text = String(fields.map(\.label).joined(separator: "  ").prefix(100))
    button.setAccessibilityLabel(["方舟快捷中心", text].joined(separator: " "))
    if config.titles.contains(where: { $0.metric != nil || $0.standalone == true }) {
      let layout = MenuBarArtwork.render(fields, icon: config.icon ? artwork : nil)
      starts = layout.starts
      let image = layout.image
      let length = image.size.width + 12
      if item.length != length { item.length = length }
      if !button.title.isEmpty { button.title = "" }
      if button.imagePosition != .imageOnly { button.imagePosition = .imageOnly }
      if button.imageScaling != .scaleNone { button.imageScaling = .scaleNone }
      button.image = image
      return
    }
    let showIcon = config.icon || text.isEmpty
    item.length = text.isEmpty ? NSStatusItem.squareLength : NSStatusItem.variableLength
    button.imageScaling = .scaleProportionallyDown
    button.image = showIcon ? artwork : nil
    button.imagePosition = text.isEmpty ? .imageOnly : showIcon ? .imageLeading : .noImage
    button.font = .monospacedDigitSystemFont(ofSize: 13, weight: .medium)
    button.title = text.isEmpty ? "" : (showIcon ? " " : "") + text
  }
}
