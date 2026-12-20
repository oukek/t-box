import Foundation
import ServiceManagement
import AppKit

struct MacStartupItem: Identifiable {
  let url: URL
  let label: String
  let mark: MacFileMark
  let enabled: Bool?
  let scope: String
  let userAgent: Bool
  let association: String?
  let appTitle: String?
  var id: String { url.path }

  static func overrides(_ data: Data) throws -> [String: Bool] {
    let text = String(decoding: data, as: UTF8.self)
    guard text.contains("disabled services") else { throw MacSystemQuery.Failure.invalid }
    var values = [String: Bool]()
    for line in text.components(separatedBy: .newlines) {
      let parts = line.components(separatedBy: "=>")
      guard parts.count == 2 else { continue }
      let name = parts[0].trimmingCharacters(in: CharacterSet.whitespaces.union(CharacterSet(charactersIn: "\"")))
      let state = parts[1].trimmingCharacters(in: .whitespaces)
      if ["disabled","enabled","true","false"].contains(state) { values[name] = state == "disabled" || state == "true" }
    }
    return values
  }

  static func plist(_ url: URL) -> [String: Any]? {
    guard let mark = MacFileMark.read(url), mark.isFile, mark.links == 1, !mark.placeholder,
      mark.size < 1_048_576, MacFileSafety.canonical(url), let data = try? Data(contentsOf: url),
      let plist = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any] else { return nil }
    return plist
  }

  struct Group: Identifiable {
    let id: String
    let title: String
    let entries: [MacStartupItem]
    var state: String {
      let known = entries.compactMap(\.enabled)
      if known.isEmpty { return "系统管理" }
      if known.count != entries.count { return "含系统管理项" }
      if known.allSatisfy({ $0 }) { return "全部允许" }
      if known.allSatisfy({ !$0 }) { return "全部停用" }
      return "部分允许"
    }
  }

  static func groups(_ entries: [Self], matching filter: String = "") -> [Group] {
    // Never guess an association based on an organisation or a label prefix.
    let groups = Dictionary(grouping: entries) { item in item.association ?? "item:" + item.id }
    return groups.compactMap { id, values -> Group? in
      guard let first = values.first, filter.isEmpty || values.contains(where: { row in
        [row.appTitle, row.association, row.label, row.scope].compactMap { $0 }.contains { $0.localizedCaseInsensitiveContains(filter) }
      }) else { return nil }
      return .init(id: id, title: values.compactMap(\.appTitle).first ?? first.association ?? first.label, entries: values)
    }.sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
  }

  private static func owner(_ info: [String: Any]) -> (String?, String?) {
    let associated = info["AssociatedBundleIdentifiers"] as? [String] ?? []
    let explicit = associated.count == 1 && MacInstalledApp.allowedID(associated[0]) ? associated[0] : nil
    let program = info["Program"] as? String ?? (info["ProgramArguments"] as? [String])?.first
    guard let program, program.hasPrefix("/"), !program.contains("/../"),
      let app = program.range(of: ".app/Contents/") else { return (explicit, nil) }
    let path = String(program[..<app.lowerBound])
    return (explicit ?? "app:" + path, (path as NSString).lastPathComponent)
  }

  static func list(home: URL = FileManager.default.homeDirectoryForCurrentUser,
                   shared: URL = URL(fileURLWithPath: "/Library"), overrides: [String: Bool]?) throws -> [Self] {
    var result = [Self]()
    let roots = [
      (home.appendingPathComponent("Library/LaunchAgents"), "个人启动项", true),
      (shared.appendingPathComponent("LaunchAgents"), "共享启动项", false),
      (shared.appendingPathComponent("LaunchDaemons"), "系统后台服务", false),
    ]
    for (folder, name, user) in roots {
      let paths = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
      for url in paths where url.pathExtension == "plist" {
        try Task.checkCancellation()
        guard let record = MacFileMark.read(url), let info = plist(url), let label = info["Label"] as? String,
          MacSystemQuery.validLabel(label) else { continue }
        let controllable = user && record.owner == getuid() && !label.lowercased().hasPrefix("cn.tboxos.")
        let override = overrides?[label]
        let policy = override ?? (info["Disabled"] as? Bool ?? false)
        let (association, title) = owner(info)
        result.append(Self(url: url, label: label, mark: record, enabled: user && overrides != nil ? !policy : nil,
          scope: name, userAgent: controllable, association: association, appTitle: title))
      }
    }
    return result.sorted { a, b in
      if a.userAgent != b.userAgent { return a.userAgent }
      return a.label.localizedCaseInsensitiveCompare(b.label) == .orderedAscending
    }
  }

  func change(to desired: Bool) async throws {
    let root = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/LaunchAgents")
    guard userAgent, enabled != nil, MacSystemQuery.validLabel(label), !label.lowercased().hasPrefix("cn.tboxos."),
      mark.owner == getuid(), url.deletingLastPathComponent().path == root.path, MacFileMark.read(url) == mark,
      Self.plist(url)?["Label"] as? String == label else { throw MacReviewError.changed }
    try Task.checkCancellation()
    _ = try await MacSystemQuery.login(label: label, enabled: desired).run()
    let verified = try Self.overrides(try await MacSystemQuery.disabledAgents.run())
    guard verified[label] == !desired else { throw MacSystemQuery.Failure.failed }
  }
}

@MainActor enum MacSettings {
  enum Pane: String, CaseIterable {
    case disk = "Privacy_AllFiles", camera = "Privacy_Camera", microphone = "Privacy_Microphone"
    case screen = "Privacy_ScreenCapture", automation = "Privacy_Automation", photos = "Privacy_Photos"
    case accessibility = "Privacy_Accessibility", files = "Privacy_FilesAndFolders"
    var title: String {
      switch self {
      case .disk: return "完全磁盘访问权限"
      case .files: return "文件与文件夹"
      case .camera: return "摄像头"
      case .microphone: return "麦克风"
      case .screen: return "录屏与系统音频"
      case .automation: return "自动化"
      case .photos: return "照片"
      case .accessibility: return "辅助功能"
      }
    }
  }
  static func open(_ pane: Pane) {
    if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?" + pane.rawValue) {
      NSWorkspace.shared.open(url)
    }
  }
  static func loginItems() {
    if #available(macOS 13, *) { SMAppService.openSystemSettingsLoginItems() }
    else if let url = URL(string: "x-apple.systempreferences:com.apple.preference.users?LoginItems") { NSWorkspace.shared.open(url) }
  }
}

