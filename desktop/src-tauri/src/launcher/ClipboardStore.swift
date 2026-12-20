import CryptoKit
import Foundation
import ImageIO
import Security
import SQLite3

/// Per-account local storage. Only the insertion order and opaque deduplication tokens
/// are visible to SQLite. Never send pasteboard contents to the shell or plugins.
/// All access is serialized on queue, including transitions between different owners.
final class ClipboardStore: @unchecked Sendable {
  struct Entry: Identifiable, Codable {
    let id: Data
    var date: Date
    let type: String
    let text: String?
    let thumbnail: Data?
    let summary: String
    let detail: String
  }

  enum Failure: Error { case storage, keychain, image }
  static let limit = 50
  static let maxText = 256 * 1024
  static let maxImage = 12 * 1024 * 1024
  static let queue = DispatchQueue(label: "ark.clipboard.storage", qos: .utility)
  private let file: URL
  private let loadKey: () throws -> SymmetricKey
  private var db: OpaquePointer?
  private var key: SymmetricKey?
  private static let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

  enum Collection: String { case clipboard = "Clipboard", captures = "Captures" }

  init(account: String, collection: Collection = .clipboard, base: URL? = nil, key: (() throws -> SymmetricKey)? = nil) {
    let bundle = Bundle.main.bundleIdentifier ?? "cn.tboxos.desktop"
    let folder = base ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
      .appendingPathComponent(bundle).appendingPathComponent(collection.rawValue, isDirectory: true)
    file = folder.appendingPathComponent(account + ".sqlite")
    loadKey = key ?? { try Self.deviceKey(service: bundle + "." + collection.rawValue.lowercased(), account: account) }
  }

  deinit { if let db { sqlite3_close_v2(db) } }

  private static func deviceKey(service: String, account: String) throws -> SymmetricKey {
    let item: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
      kSecAttrAccount as String: account, kSecAttrSynchronizable as String: false,
    ]
    var query = item
    query[kSecReturnData as String] = true
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    var result: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &result)
    if status == errSecSuccess, let bytes = result as? Data, bytes.count == 32 { return SymmetricKey(data: bytes) }
    guard status == errSecItemNotFound else { throw Failure.keychain }
    let key = SymmetricKey(size: .bits256)
    var create = item
    create[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
    create[kSecValueData as String] = key.withUnsafeBytes { Data($0) }
    guard SecItemAdd(create as CFDictionary, nil) == errSecSuccess else { throw Failure.keychain }
    return key
  }

  private func connect() throws -> SymmetricKey {
    dispatchPrecondition(condition: .onQueue(Self.queue))
    if let key { return key }
    let key = try loadKey()
    var folder = file.deletingLastPathComponent()
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try? folder.setResourceValues(values)
    // Resolve existing system directory aliases (notably /var → /private/var)
    // after creating the parent. Keep NOFOLLOW for the database file itself.
    guard let resolved = realpath(folder.path, nil) else { throw Failure.storage }
    defer { free(resolved) }
    let path = String(cString: resolved) + "/" + file.lastPathComponent
    guard sqlite3_open_v2(path, &db, SQLITE_OPEN_CREATE | SQLITE_OPEN_READWRITE | SQLITE_OPEN_NOFOLLOW, nil) == SQLITE_OK else {
      sqlite3_close_v2(db)
      db = nil
      throw Failure.storage
    }
    sqlite3_busy_timeout(db, 1800)
    do {
      try execute("""
        PRAGMA secure_delete=ON;
        PRAGMA auto_vacuum=FULL;
        CREATE TABLE IF NOT EXISTS history (
          position INTEGER PRIMARY KEY, token BLOB NOT NULL UNIQUE,
          metadata BLOB NOT NULL, original BLOB
        );
        """)
    } catch {
      sqlite3_close_v2(db)
      db = nil
      throw error
    }
    self.key = key
    return key
  }

  private func execute(_ sql: String) throws {
    guard sqlite3_exec(db, sql, nil, nil, nil) == SQLITE_OK else { throw Failure.storage }
  }

  private func run(_ sql: String, _ values: [Data?], row: ((OpaquePointer) throws -> Void)? = nil) throws {
    var statement: OpaquePointer?
    guard sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK, let statement else { throw Failure.storage }
    defer { sqlite3_finalize(statement) }
    for (i, data) in values.enumerated() {
      let index = Int32(i + 1)
      let status = data?.withUnsafeBytes { bytes in
        sqlite3_bind_blob(statement, index, bytes.baseAddress, Int32(bytes.count), Self.transient)
      } ?? sqlite3_bind_null(statement, index)
      guard status == SQLITE_OK else { throw Failure.storage }
    }
    while true {
      switch sqlite3_step(statement) {
      case SQLITE_ROW: try row?(statement)
      case SQLITE_DONE: return
      default: throw Failure.storage
      }
    }
  }

  private func bytes(_ statement: OpaquePointer, _ column: Int32, limit: Int) throws -> Data {
    let length = Int(sqlite3_column_bytes(statement, column))
    guard length > 0, length <= limit, let pointer = sqlite3_column_blob(statement, column) else { throw Failure.storage }
    return Data(bytes: pointer, count: length)
  }

  func recent() throws -> [Entry] {
    // Looking at an empty, disabled history should not create a Keychain item or database.
    if db == nil && !FileManager.default.fileExists(atPath: file.path) { return [] }
    let key = try connect()
    var items = [Entry]()
    try run("SELECT token, metadata FROM history ORDER BY position DESC LIMIT \(Self.limit)", []) { statement in
      items.append(try self.metadata(statement, key: key))
    }
    return items
  }

  private func metadata(_ statement: OpaquePointer, key: SymmetricKey) throws -> Entry {
    let id = try bytes(statement, 0, limit: 32)
    let sealed = try AES.GCM.SealedBox(combined: bytes(statement, 1, limit: 1024 * 1024))
    let clear = try AES.GCM.open(sealed, using: key, authenticating: id + [0])
    let entry = try PropertyListDecoder().decode(Entry.self, from: clear)
    guard entry.id == id else { throw Failure.storage }
    return entry
  }

  func record(_ data: Data, type: String, text: String? = nil) throws -> Entry {
    let key = try connect()
    var mac = HMAC<SHA256>(key: key)
    mac.update(data: Data(type.utf8))
    mac.update(data: data)
    let id = Data(mac.finalize())
    if type == "capture.png" {
      var existing: Entry?
      try run("SELECT token, metadata FROM history WHERE token = ?", [id]) { statement in
        existing = try self.metadata(statement, key: key)
      }
      // The user may have renamed a previous export. Keep its title and
      // encrypted pixels intact when the exact same image is used again.
      if var existing {
        existing.date = Date()
        try promote(existing)
        return existing
      }
    }
    let entry: Entry
    var original: Data?
    if let text {
      guard data.count <= Self.maxText else { throw Failure.storage }
      let summary = text.prefix(100).split(whereSeparator: \.isWhitespace).joined(separator: " ")
      entry = Entry(id: id, date: Date(), type: type, text: text, thumbnail: nil, summary: summary, detail: "文字 · \(text.count) 字")
    } else {
      guard data.count <= Self.maxImage, let (thumbnail, detail) = Self.thumbnail(data, size: 90) else { throw Failure.image }
      entry = Entry(id: id, date: Date(), type: type, text: nil, thumbnail: thumbnail, summary: type == "capture.png" ? "方舟截图" : "图片", detail: detail)
      original = try AES.GCM.seal(data, using: key, authenticating: id + [1]).combined
      guard original != nil else { throw Failure.storage }
    }
    let metadata = try encryptedMetadata(entry, key: key)
    try execute("BEGIN IMMEDIATE")
    do {
      try run("INSERT OR REPLACE INTO history (token, metadata, original) VALUES (?, ?, ?)", [id, metadata, original])
      try execute("DELETE FROM history WHERE position NOT IN (SELECT position FROM history ORDER BY position DESC LIMIT \(Self.limit))")
      try execute("COMMIT")
    } catch {
      try? execute("ROLLBACK")
      throw error
    }
    return entry
  }

  func image(_ id: Data, preview: Bool) throws -> Data {
    let key = try connect()
    var value: Data?
    try run("SELECT original FROM history WHERE token = ?", [id]) { statement in
      let bytes = try self.bytes(statement, 0, limit: Self.maxImage + 64)
      value = try AES.GCM.open(AES.GCM.SealedBox(combined: bytes), using: key, authenticating: id + [1])
    }
    guard let value else { throw Failure.storage }
    if !preview { return value }
    guard let (image, _) = Self.thumbnail(value, size: 940) else { throw Failure.image }
    return image
  }

  private func encryptedMetadata(_ entry: Entry, key: SymmetricKey) throws -> Data {
    let encoded = try PropertyListEncoder().encode(entry)
    guard let metadata = try AES.GCM.seal(encoded, using: key, authenticating: entry.id + [0]).combined else {
      throw Failure.storage
    }
    return metadata
  }

  func rename(_ entry: Entry, title: String) throws {
    let key = try connect()
    let updated = Entry(id: entry.id, date: entry.date, type: entry.type, text: entry.text, thumbnail: entry.thumbnail,
                        summary: String(title.prefix(80)), detail: entry.detail)
    try run("UPDATE history SET metadata = ? WHERE token = ?", [try encryptedMetadata(updated, key: key), entry.id])
  }

  func promote(_ entry: Entry) throws {
    let key = try connect()
    var updated = entry
    updated.date = Date()
    let metadata = try encryptedMetadata(updated, key: key)
    try run("UPDATE history SET position = (SELECT MAX(position) + 1 FROM history), metadata = ? WHERE token = ?", [metadata, entry.id])
  }

  func remove(_ id: Data? = nil) throws {
    _ = try connect()
    if let id { try run("DELETE FROM history WHERE token = ?", [id]) }
    else { try execute("DELETE FROM history") }
  }

  private static func thumbnail(_ data: Data, size: Int) -> (Data, String)? {
    guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
      let info = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
      let width = info[kCGImagePropertyPixelWidth] as? Int, let height = info[kCGImagePropertyPixelHeight] as? Int,
      width > 0, height > 0, width <= 50_000_000 / height,
      let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
        kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceShouldCacheImmediately: true, kCGImageSourceThumbnailMaxPixelSize: size,
      ] as CFDictionary) else { return nil }
    let encoded = NSMutableData()
    guard let target = CGImageDestinationCreateWithData(encoded, "public.png" as CFString, 1, nil) else { return nil }
    CGImageDestinationAddImage(target, image, nil)
    guard CGImageDestinationFinalize(target) else { return nil }
    return (encoded as Data, "\(width) × \(height)")
  }
}
