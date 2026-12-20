import Foundation
import Security

/// Shared only by the signed Finder extension and its containing macOS app.
/// No command URLs, scripts, or paths are accepted from WebViews or plugins.
struct FinderRequest: Codable, Equatable {
  enum Action: String, Codable { case archive, extract, image, create, cut, paste, settings }
  let action: Action
  let paths: [String]
  let suffix: String?
  let issued: Date

  init(_ action: Action, _ urls: [URL] = [], suffix: String? = nil, now: Date = Date()) {
    self.action = action
    paths = urls.map { $0.isFileURL ? $0.path : "" }
    self.suffix = suffix
    issued = now
  }

  var urls: [URL] { paths.map { URL(fileURLWithPath: $0, isDirectory: false) } }

  static func supportsImage(_ url: URL) -> Bool {
    url.isFileURL && !url.hasDirectoryPath && ["jpg", "jpeg", "png"].contains(url.pathExtension.lowercased())
  }

  func valid(now: Date = Date()) -> Bool {
    guard (-5...90).contains(now.timeIntervalSince(issued)), paths.count <= 1024,
          Set(paths).count == paths.count, paths.allSatisfy({ path in
            path.hasPrefix("/") && !path.contains("\0") && path.utf8.count < 1024 &&
              !path.split(separator: "/").contains(where: { $0 == ".." || $0 == "." })
          }), action == .create || suffix == nil else { return false }
    switch action {
    case .archive, .cut: return !paths.isEmpty && !paths.contains("/")
    case .image: return (1...100).contains(paths.count) && urls.allSatisfy(Self.supportsImage)
    case .extract: return paths.count == 1 && urls[0].pathExtension.lowercased() == "zip"
    case .create:
      guard let suffix else { return false }
      return paths.count == 1 && FinderFormats.clean(suffix) == suffix
    case .paste: return paths.count == 1
    case .settings: return paths.isEmpty
    }
  }
}

enum FinderFormats {
  static let defaults = ["txt", "md", "json", "csv"]
  static let limit = 12

  static func clean(_ input: String) -> String? {
    var value = input.trimmingCharacters(in: .whitespacesAndNewlines)
    if value.hasPrefix(".") { value.removeFirst() }
    guard (1...32).contains(value.utf8.count),
      value.split(separator: ".", omittingEmptySubsequences: false).allSatisfy({ part in
        guard let first = part.first, first.isLetter || first.isNumber else { return false }
        return part.allSatisfy { $0.isLetter || $0.isNumber || "_+-".contains($0) }
      }) else { return nil }
    return value
  }

  static func valid(_ list: [String]) -> Bool {
    (1...limit).contains(list.count) && list.allSatisfy { clean($0) == $0 } &&
      Set(list.map { $0.lowercased() }).count == list.count
  }
}

struct FinderMailbox {
  let root: URL
  private var inbox: URL { root.appendingPathComponent("Requests", isDirectory: true) }
  private var formatsURL: URL { root.appendingPathComponent("formats.json", isDirectory: false) }
  private static let maxBytes = 2 * 1024 * 1024

  static var shared: Self? {
    guard let task = SecTaskCreateFromSelf(nil),
      let groups = SecTaskCopyValueForEntitlement(task, "com.apple.security.application-groups" as CFString, nil) as? [String],
      let group = groups.first(where: { $0.hasSuffix(".desktop.finder") || $0.hasSuffix(".desktop.dev.finder") }),
      let base = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) else { return nil }
    return Self(root: base.appendingPathComponent("FinderMenu", isDirectory: true))
  }

  var notification: Notification.Name { Notification.Name("cn.tboxos.ark.finder.pending") }

  var formats: [String] {
    guard let bytes = try? Data(contentsOf: formatsURL), bytes.count <= 4096,
          let values = try? JSONDecoder().decode([String].self, from: bytes),
          FinderFormats.valid(values) else { return FinderFormats.defaults }
    return values
  }

  func save(_ values: [String]) throws {
    guard FinderFormats.valid(values) else { throw CocoaError(.fileWriteInvalidFileName) }
    try prepare()
    try JSONEncoder().encode(values).write(to: formatsURL, options: .atomic)
  }

  private func prepare() throws {
    try FileManager.default.createDirectory(at: inbox, withIntermediateDirectories: true,
      attributes: [.posixPermissions: 0o700])
  }

  func send(_ request: FinderRequest) throws {
    try prepare()
    let bytes = try JSONEncoder().encode(request)
    guard request.valid(), bytes.count <= Self.maxBytes else { throw CocoaError(.fileWriteInvalidFileName) }
    try bytes.write(to: inbox.appendingPathComponent(UUID().uuidString + ".json"), options: .atomic)
  }

  /// Atomically claim each message before decoding. A second wake-up cannot
  /// replay the same file operation. No paths are sent in the wake-up itself.
  func take(now: Date = Date()) -> [FinderRequest] {
    let fm = FileManager.default
    guard let entries = try? fm.contentsOfDirectory(at: inbox, includingPropertiesForKeys: [.contentModificationDateKey],
      options: [.skipsHiddenFiles]) else { return [] }
    var pending = [FinderRequest]()
    for entry in entries where UUID(uuidString: entry.deletingPathExtension().lastPathComponent) != nil {
      let values = try? entry.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .contentModificationDateKey, .fileSizeKey])
      guard values?.isRegularFile == true, values?.isSymbolicLink == false else { continue }
      if entry.pathExtension == "claimed", now.timeIntervalSince(values?.contentModificationDate ?? now) > 90 {
        try? fm.removeItem(at: entry)
      }
      guard entry.pathExtension == "json" else { continue }
      let claimed = entry.deletingPathExtension().appendingPathExtension("claimed")
      do { try fm.moveItem(at: entry, to: claimed) } catch { continue }
      defer { try? fm.removeItem(at: claimed) }
      guard let size = values?.fileSize, size <= Self.maxBytes,
        let bytes = try? Data(contentsOf: claimed), bytes.count <= Self.maxBytes,
        let message = try? JSONDecoder().decode(FinderRequest.self, from: bytes), message.valid(now: now) else { continue }
      pending.append(message)
    }
    return pending.sorted { $0.issued < $1.issued }
  }
}
