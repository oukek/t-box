import CryptoKit
import Foundation
import Combine

/// Read only regular files immediately inside the chosen package, including
/// when a directory is being rebuilt while the developer is typing.
struct PluginDirectory {
  private let folder: FileHandle

  init(_ canonical: URL) throws {
    let fd = open(canonical.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
    guard fd >= 0 else { throw LauncherPluginError.message("无法打开插件目录") }
    folder = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
  }

  func file(_ name: String, max: Int) throws -> Data {
    guard !name.contains("/"), !name.contains("\\"), !name.utf8.contains(0), name != ".", name != ".."
    else { throw LauncherPluginError.message("入口文件需放在插件目录内") }
    let fd = openat(folder.fileDescriptor, name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
    guard fd >= 0 else { throw LauncherPluginError.message("找不到文件或无法读取 " + name) }
    let stream = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    defer { try? stream.close() }
    var info = stat()
    guard fstat(fd, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG, info.st_size <= max,
          let data = try stream.read(upToCount: max + 1), !data.isEmpty, data.count <= max
    else { throw LauncherPluginError.message(name + " 不是有效文件或超过大小限制") }
    return data
  }
}

struct PluginPackage: Codable, Identifiable, Equatable {
  let manifest: PluginManifest
  let code: Data
  let html: String?
  var id: String { manifest.id }

  static func read(_ directory: URL) throws -> PluginPackage {
    try read(PluginDirectory(directory.resolvingSymlinksInPath().standardizedFileURL))
  }

  static func read(_ root: PluginDirectory, checkManifest: (PluginManifest) throws -> Void = { _ in }) throws -> PluginPackage {
    let manifestData = try root.file("plugin.json", max: 16 * 1024)
    guard let manifest = try? JSONDecoder().decode(PluginManifest.self, from: manifestData) else {
      throw LauncherPluginError.message("请检查 plugin.json 的格式、运行环境和权限声明")
    }
    try manifest.validate()
    try checkManifest(manifest)
    let code = try root.file(manifest.entry, max: 4 * 1024 * 1024)
    var html: String?
    if let ui = manifest.ui {
      let bytes = try root.file(ui, max: 96 * 1024)
      guard let page = String(data: bytes, encoding: .utf8) else { throw LauncherPluginError.message("界面文件需要使用 UTF-8 编码") }
      html = page
    }
    let package = PluginPackage(manifest: manifest, code: code, html: html)
    try package.validate()
    return package
  }

  func validate() throws {
    try manifest.validate()
    guard !code.isEmpty, code.count <= 4 * 1024 * 1024,
      (manifest.ui == nil) == (html == nil), (html?.utf8.count ?? 0) <= 96 * 1024,
      manifest.runtime == .javascript ? String(data: code, encoding: .utf8) != nil : code.starts(with: [0, 97, 115, 109, 1, 0, 0, 0])
    else { throw LauncherPluginError.message("插件入口的内容或文件大小不符合要求") }
  }

  func export(to folder: URL) throws {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
    try encoder.encode(manifest).write(to: folder.appendingPathComponent("plugin.json"), options: .withoutOverwriting)
    try code.write(to: folder.appendingPathComponent(manifest.entry), options: .withoutOverwriting)
    if let file = manifest.ui, let html {
      try Data(html.utf8).write(to: folder.appendingPathComponent(file), options: .withoutOverwriting)
    }
  }
}

struct InstalledPlugin: Identifiable, Codable {
  let package: PluginPackage
  var enabled: Bool
  var granted: Set<PluginPermission>
  var previewOverride: Bool?
  var previewOnSelect: Bool { previewOverride ?? manifest.previewOnSelect ?? false }
  var id: String { package.id }
  var manifest: PluginManifest { package.manifest }
  var shortcutID: String { "plugin:" + id }
}

@MainActor
final class PluginLibrary: ObservableObject {
  @Published private(set) var plugins: [InstalledPlugin] = []
  @Published var notice = ""
  @Published private(set) var development: PluginDevelopment?
  var developmentReloaded: (() -> Void)?
  @Published private(set) var diagnostics = [String: String]()
  private(set) var scope = UUID()
  private let base: URL
  private var folder: URL?
  private let defaults: UserDefaults
  var changed: (() -> Void)?
  var reservedKeyword: ((String) -> Bool)?

  init(base: URL? = nil, defaults: UserDefaults = .standard) {
    self.defaults = defaults
    self.base = base ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
      .appendingPathComponent(Bundle.main.bundleIdentifier ?? "cn.tboxos.desktop")
      .appendingPathComponent("Launcher")
  }

  nonisolated static func digest(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
  }

  func select(owner: String?) {
    let next = owner.map { base.appendingPathComponent(Self.digest(Data($0.utf8))) }
    guard folder != next else { return }
    stopDevelopment(notify: false)
    scope = UUID()
    folder = next
    plugins = []
    diagnostics = [:]
    notice = ""
    guard let directory = folder else { return }
    do {
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
                                             attributes: [.posixPermissions: 0o700])
      let files = try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.fileSizeKey])
      for url in files where url.pathExtension == "plugin" {
        let key = stamp(url)
        guard let digest = defaults.string(forKey: key),
          let info = try? url.resourceValues(forKeys: [.fileSizeKey, .isSymbolicLinkKey]),
          info.isSymbolicLink != true, (info.fileSize ?? Int.max) <= 7 * 1024 * 1024,
          let data = try? Data(contentsOf: url), Self.digest(data) == digest,
          let item = try? JSONDecoder().decode(InstalledPlugin.self, from: data),
          (try? item.package.validate()) != nil, item.granted.isSubset(of: item.manifest.grants),
          item.id == url.deletingPathExtension().lastPathComponent
        else {
          notice = "发现已更改或损坏的插件，已停止加载。请重新导入并确认。"
          continue
        }
        plugins.append(item)
      }
      sort()
    } catch {
      notice = "无法读取此账号的本地插件目录"
    }
  }

  func plugin(_ id: String) -> InstalledPlugin? { plugins.first { $0.id == id } }

  private func checkConflicts(_ package: PluginPackage) throws {
    try package.validate()
    if let word = package.manifest.keywords.first(where: { reservedKeyword?($0) == true }) {
      throw LauncherPluginError.message("触发词「" + word + "」已用于方舟应用，请修改后再导入")
    }
    let keys = Set(package.manifest.keywords.map { $0.lowercased() })
    if let existing = plugins.first(where: { $0.id != package.id && !keys.isDisjoint(with: $0.manifest.keywords.map { $0.lowercased() }) }) {
      throw LauncherPluginError.message("关键词已用于「" + existing.manifest.name + "」，请修改后再安装")
    }
  }

  func install(_ package: PluginPackage, grants: Set<PluginPermission>) throws {
    try checkConflicts(package)
    if let dev = development, dev.plugin.id != package.id,
       !Set(dev.plugin.manifest.keywords.map { $0.lowercased() }).isDisjoint(with: package.manifest.keywords.map { $0.lowercased() }) {
      throw LauncherPluginError.message("触发词与开发中的插件重复，请先停止开发")
    }
    try save(InstalledPlugin(package: package, enabled: true, granted: package.manifest.grants.intersection(grants),
                             previewOverride: plugin(package.id)?.previewOverride))
  }

  func startDevelopment(_ package: PluginPackage, at folderURL: URL, grants: Set<PluginPermission>) throws {
    guard folder != nil else { throw LauncherPluginError.message("请等待方舟加载完成") }
    try checkConflicts(package)
    let next = try PluginDevelopment(package: package, directory: folderURL, grants: grants)
    stopDevelopment(notify: false)
    development = next
    next.reloaded = { [weak self, weak next] in
      guard let self, let next, self.development === next else { return }
      self.developmentReloaded?()
    }
    next.watch()
    changed?()
  }

  func stopDevelopment(notify: Bool = true) {
    guard let current = development else { return }
    current.stop()
    development = nil
    if notify { changed?() }
  }

  func save(_ plugin: InstalledPlugin) throws {
    guard let folder, plugin.granted.isSubset(of: plugin.manifest.grants) else {
      throw LauncherPluginError.message("账号或插件权限已变化")
    }
    let file = folder.appendingPathComponent(plugin.id + ".plugin")
    let data = try JSONEncoder().encode(plugin)
    try data.write(to: file, options: .atomic)
    defaults.set(Self.digest(data), forKey: stamp(file))
    if development?.plugin.id == plugin.id { stopDevelopment(notify: false) }
    plugins.removeAll { $0.id == plugin.id }
    plugins.append(plugin)
    diagnostics[plugin.id] = nil
    sort()
    changed?()
  }

  func uninstall(_ id: String) throws {
    guard let folder, plugin(id) != nil else { return }
    let file = folder.appendingPathComponent(id + ".plugin")
    let prefs = folder.appendingPathComponent(id + ".prefs")
    if FileManager.default.fileExists(atPath: prefs.path) { try FileManager.default.removeItem(at: prefs) }
    try FileManager.default.removeItem(at: file)
    defaults.removeObject(forKey: stamp(file))
    if development?.plugin.id == id { stopDevelopment(notify: false) }
    plugins.removeAll { $0.id == id }
    diagnostics[id] = nil
    changed?()
  }

  func record(_ id: String, _ report: String) {
    if plugin(id) != nil { diagnostics[id] = report }
  }

  func storage(_ id: String) -> [String: String] {
    guard let folder, let item = plugin(id), item.enabled, item.granted.contains(.storage),
      let data = try? Data(contentsOf: folder.appendingPathComponent(id + ".prefs")), data.count <= 16384
    else { return [:] }
    return (try? JSONDecoder().decode([String: String].self, from: data)) ?? [:]
  }

  func store(_ values: [String: String], for id: String) throws {
    guard let folder, let item = plugin(id), item.enabled, item.granted.contains(.storage),
      let bytes = try? JSONEncoder().encode(values), bytes.count <= 16384
    else { throw LauncherPluginError.message("插件没有存储权限或数据超过 16 KB") }
    try bytes.write(to: folder.appendingPathComponent(id + ".prefs"), options: .atomic)
  }

  private func stamp(_ url: URL) -> String {
    let owner = url.deletingLastPathComponent().lastPathComponent
    return "ark.plugin." + owner + "." + url.lastPathComponent
  }

  private func sort() {
    plugins.sort { $0.manifest.name.localizedStandardCompare($1.manifest.name) == .orderedAscending }
  }
}
