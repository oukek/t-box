import AppKit
import UniformTypeIdentifiers

/// Only permanent originals are bookmarked. Ephemeral screenshots and pasted data get
/// private, expiring copies, with an aggregate size bound. Never remove a resolved bookmark.
struct IslandTrayStore {
  struct Record: Codable, Identifiable {
    let id: UUID
    let name: String
    let bytes: Int64
    let received: Date
    let bookmark: Data?
    var temporary: Bool { bookmark == nil }
  }
  struct File: Identifiable {
    let record: Record
    let url: URL?
    var id: UUID { record.id }
  }
  enum Failure: LocalizedError {
    case unsupported, quota, expired, unavailable
    var errorDescription: String? {
      switch self {
      case .unsupported: return "暂存只接收本机的普通文件。"
      case .quota: return "最多暂存 30 个文件，临时副本总计不超过 100 MB。"
      case .expired: return "文件已移动或不可读，请再次拖入。"
      case .unavailable: return "一次可交给应用 1 到 10 个文件，总大小不超过 16 MiB。"
      }
    }
  }

  static let lifetime: TimeInterval = 24 * 60 * 60
  static let limit: Int64 = 100_000_000
  let directory: URL
  let temporary: URL
  private var index: URL { directory.appendingPathComponent("items.json") }
  init(owner: String, root: URL? = nil, temporary: URL = FileManager.default.temporaryDirectory) {
    let app = root ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
      .appendingPathComponent(Bundle.main.bundleIdentifier ?? "Ark")
    directory = app.appendingPathComponent("Island/Shelf/" + IslandPreferences.namespace(owner), isDirectory: true)
    self.temporary = temporary.resolvingSymlinksInPath()
  }

  private func prepare() throws {
    var url = directory
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    var options = URLResourceValues()
    options.isExcludedFromBackup = true
    try? url.setResourceValues(options)
  }

  private func copyURL(_ record: Record) -> URL {
    directory.appendingPathComponent(record.id.uuidString).appendingPathComponent(record.name)
  }
  private func resolve(_ record: Record) -> URL? {
    var stale = false
    let url: URL?
    if let data = record.bookmark {
      url = try? URL(resolvingBookmarkData: data, options: [.withoutUI, .withoutMounting], relativeTo: nil, bookmarkDataIsStale: &stale)
    } else { url = copyURL(record) }
    guard let url, Self.regular(url) != nil else { return nil }
    return url
  }
  static func regular(_ url: URL) -> Int64? {
    guard url.isFileURL, let info = try? url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey]),
      info.isRegularFile == true, info.isSymbolicLink != true, let size = info.fileSize else { return nil }
    return Int64(size)
  }

  func records() throws -> [Record] {
    guard FileManager.default.fileExists(atPath: index.path) else { return [] }
    let rows = try JSONDecoder().decode([Record].self, from: Data(contentsOf: index))
    guard rows.count <= 30, Set(rows.map(\.id)).count == rows.count, rows.allSatisfy({
      !$0.name.isEmpty && $0.name != "." && $0.name != ".." && !$0.name.contains("/") && $0.bytes >= 0 && (!$0.temporary || $0.bytes <= Self.limit)
    }) else { throw Failure.unsupported }
    return rows
  }

  private func save(_ rows: [Record]) throws {
    try prepare()
    try JSONEncoder().encode(rows).write(to: index, options: .atomic)
  }
  func load(now: Date = Date()) throws -> [File] {
    let all = try records()
    let kept = all.filter { !$0.temporary || now.timeIntervalSince($0.received) < Self.lifetime }
    if kept.count != all.count { try save(kept) }
    // Orphaned UUID directories are private copies left by a crash or an expired record.
    let names = Set(kept.filter(\.temporary).map { $0.id.uuidString })
    for url in (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
      where UUID(uuidString: url.lastPathComponent) != nil && !names.contains(url.lastPathComponent) {
      try? FileManager.default.removeItem(at: url)
    }
    return kept.map { File(record: $0, url: resolve($0)) }
  }

  func insert(_ urls: [URL], now: Date = Date()) throws -> [File] {
    guard !urls.isEmpty, urls.count <= 30 else { throw Failure.quota }
    var files = try load(now: now)
    var rows = files.map(\.record)
    var size = rows.filter(\.temporary).reduce(Int64(0)) { $0 + $1.bytes }
    try prepare()
    var copies = [URL]()
    do {
      for raw in urls {
        guard let bytes = Self.regular(raw) else { throw Failure.unsupported }
        let url = raw.resolvingSymlinksInPath()
        if files.contains(where: { $0.url?.standardizedFileURL == url.standardizedFileURL }) { continue }
        guard rows.count < 30 else { throw Failure.quota }
        let ephemeral = url.path.hasPrefix(temporary.path + "/") || url.path.hasPrefix("/private/tmp/") ||
          url.path.contains("/.TemporaryItems/") || url.path.contains("/com.apple.screencaptureui/")
        let bookmark = ephemeral ? nil : try url.bookmarkData(options: .minimalBookmark, includingResourceValuesForKeys: nil, relativeTo: nil)
        let row = Record(id: UUID(), name: url.lastPathComponent, bytes: bytes, received: now, bookmark: bookmark)
        if ephemeral {
          guard bytes <= Self.limit - size else { throw Failure.quota }
          let copy = copyURL(row)
          let parent = copy.deletingLastPathComponent()
          try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
          copies.append(parent)
          try FileManager.default.copyItem(at: url, to: copy)
          guard Self.regular(copy) == bytes else { throw Failure.expired }
          size += bytes
        }
        rows.insert(row, at: 0)
        files.insert(File(record: row, url: ephemeral ? copyURL(row) : url), at: 0)
      }
      try save(rows)
      return files
    } catch {
      for parent in copies { try? FileManager.default.removeItem(at: parent) }
      throw error
    }
  }

  func remove(_ ids: Set<UUID>) throws -> [File] {
    try save(records().filter { !ids.contains($0.id) })
    return try load()
  }

  static func payload(_ urls: [URL]) throws -> String {
    guard (1...10).contains(urls.count) else { throw Failure.unavailable }
    var budget = 16 * 1024 * 1024
    var files = [[String: String]]()
    for url in urls {
      guard let size = regular(url), size <= budget else { throw Failure.unavailable }
      let handle = try FileHandle(forReadingFrom: url)
      defer { try? handle.close() }
      let data = try handle.read(upToCount: budget + 1) ?? Data()
      guard data.count <= budget, data.count == size else { throw Failure.expired }
      budget -= data.count
      files.append(["name": url.lastPathComponent,
                    "type": UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream",
                    "data": data.base64EncodedString()])
    }
    return String(decoding: try JSONSerialization.data(withJSONObject: files), as: UTF8.self)
  }
}
