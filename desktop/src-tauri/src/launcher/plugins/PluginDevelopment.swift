import Combine
import Foundation

/// A development session never enters the installed-plugin database or the
/// account's preferences. Its grants belong to this exact review of this folder.
@MainActor
final class PluginDevelopment: ObservableObject, Identifiable {
  let id = UUID()
  let directory: URL
  @Published private(set) var plugin: InstalledPlugin
  @Published private(set) var buildError: String?
  @Published private(set) var run: PluginDebugRun?
  @Published private(set) var revision = 1
  private(set) var preferences = [String: String]()
  private(set) var stopped = false
  private var monitor: Task<Void, Never>?
  private let stamp: PluginBuildStamp
  var reloaded: (() -> Void)?
  var launchID: String { "dev:" + plugin.id }

  init(package: PluginPackage, directory: URL, grants: Set<PluginPermission>) throws {
    let root = directory.resolvingSymlinksInPath().standardizedFileURL
    let stamp = try PluginBuildStamp(root, manifest: package.manifest)
    guard !stamp.building, try stamp.load(root, approved: package.manifest) == package else {
      throw LauncherPluginError.message("构建内容已改变，请在构建完成后重新选择目录")
    }
    self.directory = root
    self.stamp = stamp
    self.plugin = InstalledPlugin(package: package, enabled: true, granted: grants.intersection(package.manifest.grants))
    self.buildError = stamp.error
  }

  deinit { monitor?.cancel() }

  func watch() {
    let directory = directory, approved = plugin.manifest
    let initial = stamp
    monitor = Task.detached(priority: .utility) { [weak self] in
      var applied = initial
      var observed: PluginBuildStamp?
      var rejected: PluginBuildStamp?
      var failure: String? = initial.error
      while !Task.isCancelled {
        try? await Task.sleep(nanoseconds: 300_000_000)
        guard !Task.isCancelled, self != nil else { return }
        do {
          let next = try PluginBuildStamp(directory, manifest: approved)
          guard !next.building else { observed = nil; continue }
          if let message = next.error { throw LauncherPluginError.message(message) }
          if (failure == nil && next == applied) || next == rejected { continue }
          // CLI commits by writing a new marker after all files. Loose packages
          // must instead be unchanged across two polls and the full read.
          if next.token == nil && applied.token == nil && next != observed {
            observed = next
            continue
          }
          if let token = applied.token, next.token == nil || (next.token == token && next.files != applied.files) {
            throw LauncherPluginError.message("产物与最近一次构建不一致，请重新构建")
          }
          // Never re-read an unchanged, broken binary on every poll.
          rejected = next
          let fresh = try next.load(directory, approved: approved)
          rejected = nil
          guard !Task.isCancelled else { return }
          applied = next
          failure = nil
          await self?.refresh(fresh, issue: nil)
        } catch {
          if Task.isCancelled { return }
          let message = error.localizedDescription
          guard message != failure else { continue }
          failure = message
          await self?.refresh(nil, issue: message)
        }
      }
    }
  }

  private func refresh(_ package: PluginPackage?, issue: String?) {
    guard !stopped else { return }
    if let package {
      plugin = InstalledPlugin(package: package, enabled: true, granted: plugin.granted)
    }
    clearConsole()
    buildError = issue
    revision += 1
    reloaded?()
  }

  func updateGrants(_ grants: Set<PluginPermission>) {
    guard !stopped else { return }
    let next = grants.intersection(plugin.manifest.grants)
    guard next != plugin.granted else { return }
    preferences.removeAll()
    clearConsole()
    plugin.granted = next
    revision += 1
    reloaded?()
  }

  func store(_ values: [String: String]) throws {
    guard !stopped, plugin.granted.contains(.storage),
          let data = try? JSONEncoder().encode(values), data.count <= 16384 else {
      throw LauncherPluginError.message("插件没有存储权限或数据超过 16 KB")
    }
    preferences = values
  }

  func record(_ report: PluginDebugRun) {
    if !stopped { run = report }
  }

  func clearConsole() { run = nil }

  func stop() {
    stopped = true
    monitor?.cancel()
    monitor = nil
    reloaded = nil
    preferences.removeAll()
    clearConsole()
    plugin.granted = []
  }
}

/// Metadata polling is confined to the selected folder and the CLI's two
/// sibling status files. Idle sessions never re-read the Wasm binary.
private struct PluginBuildStamp: Equatable {
  struct File: Equatable {
    let inode: UInt64
    let bytes: Int64
    let modified: timespec
    let changed: timespec

    init?(_ url: URL) {
      var info = stat()
      guard lstat(url.path, &info) == 0 else { return nil }
      inode = UInt64(info.st_ino)
      bytes = info.st_size
      modified = info.st_mtimespec
      changed = info.st_ctimespec
    }

    static func == (a: Self, b: Self) -> Bool {
      a.inode == b.inode && a.bytes == b.bytes &&
        a.modified.tv_sec == b.modified.tv_sec && a.modified.tv_nsec == b.modified.tv_nsec &&
        a.changed.tv_sec == b.changed.tv_sec && a.changed.tv_nsec == b.changed.tv_nsec
    }
  }
  let files: [File?]
  let token: String?
  let building: Bool
  let error: String?

  init(_ root: URL, manifest: PluginManifest) throws {
    guard root.resolvingSymlinksInPath().standardizedFileURL.path == root.path else {
      throw LauncherPluginError.message("开发目录不能重定向到其他位置，请重新选择")
    }
    let names = ["plugin.json", manifest.entry, manifest.ui].compactMap { $0 }
    files = names.map { File(root.appendingPathComponent($0)) }
    let parent = root.deletingLastPathComponent()
    let tracked = File(root.appendingPathComponent(".ark-reload")) != nil
    let companion = tracked || (root.lastPathComponent == "plugin" && parent.lastPathComponent == "target")
    building = companion && File(parent.appendingPathComponent(".ark-building")) != nil
    if !building && companion && File(parent.appendingPathComponent(".ark-build-error")) != nil {
      let note = try? PluginDirectory(parent).file(".ark-build-error", max: 64 * 1024)
      let message = note.flatMap { String(data: $0, encoding: .utf8) }?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      error = "构建失败，" + (message.isEmpty ? "请查看开发终端" : String(message.prefix(4096)))
    } else {
      error = nil
    }
    if tracked && !building {
      let data = try PluginDirectory(root).file(".ark-reload", max: 256)
      guard let marker = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
            !marker.isEmpty else { throw LauncherPluginError.message("构建标记无效，请重新构建") }
      token = marker
    } else {
      token = nil
    }
  }

  func load(_ root: URL, approved: PluginManifest) throws -> PluginPackage {
    let fresh = try PluginPackage.read(PluginDirectory(root)) { manifest in
      // Reject a changed manifest before opening any newly named entry.
      guard manifest.id == approved.id, manifest.name == approved.name,
            manifest.keywords == approved.keywords, manifest.runtime == approved.runtime,
            manifest.entry == approved.entry, manifest.ui == approved.ui,
            manifest.frontmost == approved.frontmost, manifest.grants == approved.grants,
            manifest.domains == approved.domains else {
        throw LauncherPluginError.message("插件身份、入口、触发条件或权限已更改，请重新选择开发目录并确认")
      }
    }
    guard try PluginBuildStamp(root, manifest: approved) == self else {
      throw LauncherPluginError.message("正在写入构建文件，等待下一次刷新")
    }
    return fresh
  }
}

/// Only requested for the in-memory development session. Keep the JSON even
/// when decoding the result into the typed panel model subsequently fails.
struct PluginWorkerTrace {
  let logs: String
  let output: String
  var detail: String

  init(_ bytes: Data) {
    let object = (try? JSONSerialization.jsonObject(with: bytes)) as? [String: Any] ?? [:]
    let messages = object["logs"] as? [[String: String]] ?? []
    logs = messages.prefix(32).map { "[" + ($0["level"] ?? "log") + "] " + ($0["message"] ?? "") }.joined(separator: "\n")
    detail = object["detail"] as? String ?? object["error"] as? String ?? ""
    if let result = object["result"], let data = try? JSONSerialization.data(
      withJSONObject: result, options: [.prettyPrinted, .sortedKeys, .fragmentsAllowed, .withoutEscapingSlashes]
    ) { output = String(decoding: data, as: UTF8.self) }
    else { output = "" }
  }
}

struct PluginDebugRun {
  let action: String
  let input: String
  let trace: PluginWorkerTrace?
  let durationMS: UInt64
  var issue = ""

  init(input: PluginInput, trace: PluginWorkerTrace?, durationMS: UInt64) {
    self.action = input.action.isEmpty ? "search" : input.action
    var preview = input
    if let data = preview.data { preview.data = "已隐藏文件或网络内容（\(data.utf8.count) 字节）" }
    if !preview.storage.isEmpty { preview.storage = ["…": "已隐藏插件偏好"] }
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
    self.input = (try? encoder.encode(preview)).map { String(decoding: $0, as: UTF8.self) } ?? ""
    self.trace = trace
    self.durationMS = durationMS
  }
}
