import Foundation
import CryptoKit
import Combine

/// One editing session can outlive its SwiftUI content during a temporary file drag.
@MainActor
final class IslandLayoutDraft: ObservableObject {
  let token = UUID()
  @Published var draft: IslandPreferences
  @Published var slot = 0
  @Published var tab = 0
  init(_ value: IslandPreferences = .init()) { draft = value }
}

enum IslandRole: String, Decodable { case schedule, tasks, notes, focus, widget }
struct IslandProvider: Equatable, Identifiable, Decodable {
  let id: String
  let appId: String
  let name: String
  let label: String
  let symbol: String
  let role: IslandRole
  var accepts: [String]?
  var mini: IslandMini?
  var key: String { "provider." + appId }
  var icon: String {
    switch symbol {
    case "calendar": return "calendar"
    case "timer": return "timer"
    case "checklist": return "checklist"
    case "note": return "note.text"
    case "chart": return "chart.xyaxis.line"
    default: return "square.grid.2x2"
    }
  }

  static func decode(_ raw: Any?) -> [Self] {
    guard let rows = raw as? [[String: Any]], rows.count <= 128 else { return [] }
    var used = Set<String>(), ids = Set<String>()
    return rows.compactMap { row in
      guard JSONSerialization.isValidJSONObject(row),
        let data = try? JSONSerialization.data(withJSONObject: row), data.count < 2048,
        let item = try? JSONDecoder().decode(Self.self, from: data),
        item.mini?.valid != false, !item.id.isEmpty, item.id.count <= 100, !item.label.isEmpty, item.label.count <= 20,
        !item.name.isEmpty, item.name.count <= 120,
        item.appId.range(of: #"^[a-zA-Z0-9_.-]{1,80}$"#, options: .regularExpression) != nil,
        used.insert(item.appId).inserted, ids.insert(item.id).inserted else { return nil }
      return item
    }
  }
}

struct IslandModule: Identifiable, Equatable {
  let id: String
  let title: String
  let icon: String
  init(_ id: String, _ title: String, _ icon: String) {
    self.id = id; self.title = title; self.icon = icon
  }
  static func isApplicationAction(_ id: String) -> Bool {
    id.hasPrefix("action:") && id.range(of: #"^action:[\w.-]{1,80}:[\w.-]{1,80}$"#, options: .regularExpression) != nil
  }
  static let builtins = [
    Self("now", "当前活动", "waveform"), Self("today", "今日安排", "calendar"),
    Self("monitor", "系统监控", "waveform.path.ecg.rectangle"), Self("music", "音乐", "music.note"),
    Self("jobs", "后台任务", "arrow.down.circle"), Self("tray", "文件暂存", "tray"),
    Self("clipboard", "剪贴板", "doc.on.clipboard"), Self("weather", "天气", "cloud.sun"),
    Self("devices", "设备电量", "battery.75"), Self("camera", "镜像", "video"),
    Self("prompter", "提词器", "text.alignleft"), Self("inbox", "通知中心", "bell"),
  ]
  static let widgets = [
    Self("month", "完整月历", "calendar"), Self("clock", "本地时钟", "clock"),
    Self("rates", "实时网速", "arrow.up.arrow.down"), Self("memory", "内存压力", "memorychip"),
    Self("disk", "磁盘空间", "internaldrive"), Self("thermal", "温度与风扇", "thermometer"),
    Self("tools", "常用工具", "wrench.and.screwdriver"),
  ]
  static let additional = [
    Self("compose", "速记", "square.and.pencil"), Self("focus", "专注计时", "timer"),
    Self("capture", "截图", "viewfinder"), Self("launcher", "快速启动", "magnifyingglass"),
    Self("show", "打开方舟", "macwindow"),
  ]
}

struct IslandPreferences: Codable, Equatable {
  var enabled = true
  var hover = true
  var hoverDelay = 150
  var leaveDelay = 240
  var hideFullScreen = true
  var activities = true
  var showSecondary = true
  var showVolume = false
  var reduceMotion = false
  var privateAlerts = false
  var columns = ["now", "today", "monitor"]
  var scenes: IslandScenes?
  // v1 stored just one key per column. Missing stacks inherit those choices.
  var stacks: [[String]]?
  var layout: IslandLayout { IslandLayout(stacks: stacks ?? columns.map { [$0] }) }
  var shortcuts = ["tray", "clipboard", "compose", "music", "focus"]
  var media = "off"
  var city = ""
  var bluetooth = false

  static func namespace(_ owner: String) -> String {
    SHA256.hash(data: Data(owner.utf8)).prefix(16).map { String(format: "%02x", $0) }.joined()
  }
  static func read(_ owner: String, defaults: UserDefaults = .standard) -> Self {
    guard let bytes = defaults.data(forKey: "ark.island.v1." + namespace(owner)),
          var value = try? JSONDecoder().decode(Self.self, from: bytes) else { return .init() }
    value.normalize()
    return value
  }

  func store(_ owner: String, defaults: UserDefaults = .standard) {
    guard !owner.isEmpty, let data = try? JSONEncoder().encode(self) else { return }
    defaults.set(data, forKey: "ark.island.v1." + Self.namespace(owner))
  }

  mutating func normalize() {
    let builtins = Set(IslandModule.builtins.map(\.id))
    if columns.count != 3 || Set(columns).count != 3 || columns.contains(where: {
      !builtins.contains($0) && !$0.hasPrefix("provider.")
    }) { columns = Self().columns }
    var seen = Set<String>()
    if let stacks {
      let valid = builtins.union(IslandModule.widgets.map(\.id))
      let cleaned = stacks.map { stack in
        stack.filter { key in
          (valid.contains(key) || IslandScenes.custom(key) || (key.hasPrefix("provider.") && key.count <= 89)) && seen.insert(key).inserted
        }
      }
      self.stacks = cleaned.count == 3 && !seen.isEmpty ? cleaned : nil
      seen.removeAll()
    }
    let extras = builtins.union(IslandModule.additional.map(\.id))
    shortcuts = Array(shortcuts.filter { (extras.contains($0) || IslandScenes.custom($0) || IslandModule.isApplicationAction($0)) && seen.insert($0).inserted }.prefix(6))
    hoverDelay = min(900, max(80, hoverDelay))
    leaveDelay = min(1200, max(100, leaveDelay))
    if !["off", "music", "spotify"].contains(media) { media = "off" }
    city = String(city.prefix(60))
  }

  mutating func assign(_ key: String, at index: Int) {
    guard columns.indices.contains(index) else { return }
    if let old = columns.firstIndex(of: key) { columns.swapAt(old, index) }
    else { columns[index] = key }
  }

  /// Do not overwrite saved choices while the catalog is loading, offline or temporarily unavailable.
  func visibleColumns(available: Set<String>) -> [String] {
    var used = Set(columns.filter(available.contains))
    return columns.map { key in
      if available.contains(key) { return key }
      let replacement = ["now", "today", "monitor", "tray", "jobs"].first { available.contains($0) && !used.contains($0) } ?? "jobs"
      used.insert(replacement)
      return replacement
    }
  }
}
