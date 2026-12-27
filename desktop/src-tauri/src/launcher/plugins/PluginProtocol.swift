import Foundation

enum LauncherPluginError: LocalizedError {
  case message(String)

  var errorDescription: String? {
    switch self { case .message(let text): return text }
  }
}

enum PluginRuntime: String, Codable {
  case javascript, wasm
  var name: String { self == .javascript ? "JavaScript · QuickJS" : "WebAssembly" }
}

enum PluginPermission: String, Codable, CaseIterable {
  case clipboard = "clipboard.write"
  case storage = "storage.local"
  case application = "application.open"
  case file = "file.read"
  case network = "network.get"

  var label: String {
    switch self {
    case .clipboard: return "点击后写入剪贴板"
    case .storage: return "在本机保存本插件的偏好"
    case .application: return "点击后打开指定的方舟应用"
    case .file: return "点击后读取手动选择的文本文件"
    case .network: return "点击后从指定域名获取数据"
    }
  }
}

struct IslandMini: Codable, Hashable {
  let text: String
  var progress: Int?
  var effect: String?
  var valid: Bool {
    !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && text.utf16.count <= 4 &&
      !text.contains(where: \.isNewline) && (progress.map { (0...100).contains($0) } ?? true) &&
      (effect.map { ["spark", "pulse"].contains($0) } ?? true)
  }
}

struct PluginManifest: Codable, Equatable {
  let id: String
  let name: String
  let version: String
  let runtime: PluginRuntime
  let entry: String
  let keyword: String
  var description: String?
  var aliases: [String]?
  var frontmost: [String]?
  var permissions: [PluginPermission]?
  var domains: [String]?
  var ui: String?
  struct Island: Codable, Equatable {
    let label: String
    var accepts: [String]?
    var mini: IslandMini?
  }
  var island: Island?
  var previewOnSelect: Bool?

  var keywords: [String] { [keyword] + (aliases ?? []) }
  var grants: Set<PluginPermission> { Set(permissions ?? []) }

  // Both versions have already passed the three-component manifest check.
  func comparedVersion(to previous: PluginManifest) -> ComparisonResult {
    let lhs = version.split(separator: ".").compactMap { Int($0) }
    let rhs = previous.version.split(separator: ".").compactMap { Int($0) }
    if lhs == rhs { return .orderedSame }
    return lhs.lexicographicallyPrecedes(rhs) ? .orderedAscending : .orderedDescending
  }

  func validate() throws {
    if let island {
      let types = island.accepts ?? []
      guard island.mini?.valid != false, !island.label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
        island.label.utf16.count <= 20, !island.label.contains(where: \.isNewline),
        types.count == Set(types).count, Set(types).isSubset(of: ["text","url","formula","json","timestamp","color"])
        else { throw LauncherPluginError.message("灵动岛模块配置无效") }
    }
    let files = [entry, ui].compactMap { $0 }
    let validFiles = files.allSatisfy { $0.range(of: #"^[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,95}$"#, options: .regularExpression) != nil }
    guard id.range(of: #"^[a-z][a-z0-9.-]{1,63}$"#, options: .regularExpression) != nil,
      !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, name.count <= 48,
      !name.contains(where: { $0.isNewline }), (description?.count ?? 0) <= 300,
      version.range(of: #"^[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}$"#, options: .regularExpression) != nil,
      validFiles, entry.hasSuffix(runtime == .javascript ? ".js" : ".wasm"),
      ui?.hasSuffix(".html") != false, keywords.count <= 8,
      keywords.allSatisfy({ !$0.isEmpty && $0.count <= 24 && !$0.contains(where: { $0.isWhitespace || $0.isNewline }) }),
      Set(keywords.map { $0.lowercased() }).count == keywords.count,
      (frontmost ?? []).count <= 12, (frontmost ?? []).allSatisfy({ !$0.isEmpty && $0.count <= 200 }),
      grants.count == (permissions ?? []).count
    else { throw LauncherPluginError.message("插件名称、版本、关键词或入口文件不符合规范") }
    let hosts = domains ?? []
    guard hosts.count <= 8, grants.contains(.network) == !hosts.isEmpty,
      hosts.allSatisfy({ host in
        host.count < 254 && !host.hasSuffix(".local") && !host.hasSuffix(".localhost") &&
          host.range(of: #"^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$"#, options: .regularExpression) != nil
      })
    else { throw LauncherPluginError.message("网络权限需声明可访问的 HTTPS 域名") }
  }

  func matches(_ application: String?) -> Bool {
    guard let frontmost, !frontmost.isEmpty else { return true }
    return application.map { frontmost.contains($0) } ?? false
  }
}

struct PluginInput: Codable {
  var query: String
  var permissions = [String]()
  var action = ""
  var fields = [String: String]()
  var state = [String: String]()
  var storage = [String: String]()
  var data: String?
}

struct PluginAction: Decodable, Identifiable {
  enum Kind: String, Decodable { case copy, callback, fill, close, open, file, get }
  let id: String
  let title: String
  let type: Kind
  let value: String?
  var permission: PluginPermission? {
    switch type {
    case .copy: return .clipboard
    case .open: return .application
    case .file: return .file
    case .get: return .network
    default: return nil
    }
  }
}

struct PluginOutput: Decodable {
  let view: PanelNode
  let actions: [PluginAction]?
  let primary: String?
  let alternate: String?
  let state: [String: String]?
  let storage: [String: String]?

  func validatedFields(allowed: Set<PluginPermission>) throws -> [String: String] {
    let list = actions ?? []
    let ids = Set(list.map(\.id))
    var fields = [String: String]()
    var remaining = 100
    guard list.count <= 64, ids.count == list.count,
      primary.map(ids.contains) ?? true, alternate.map(ids.contains) ?? true,
      list.allSatisfy({ !$0.id.isEmpty && $0.id.count <= 64 && !$0.title.isEmpty && $0.title.count <= 48 }),
      view.validate(remaining: &remaining, fields: &fields, actions: ids),
      ids.subtracting(view.buttonIDs).union([primary ?? list.first?.id, alternate].compactMap { $0 }).count <= 16
    else { throw LauncherPluginError.message("插件返回的界面或按钮格式不正确") }
    if storage != nil && !allowed.contains(.storage) { throw LauncherPluginError.message("此插件未获本地存储权限") }
    return fields
  }
}
