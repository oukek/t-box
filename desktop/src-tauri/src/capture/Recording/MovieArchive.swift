import AVFoundation
import Foundation

/// Each pending movie lives under the current account's digest, outside caches and backups.
/// The .open marker does not contain display, window, microphone, or destination information.
struct MovieArchive {
  struct Item: Identifiable {
    let url: URL
    let date: Date
    let bytes: Int
    let interrupted: Bool
    var id: URL { url }
  }
  private(set) var directory: URL
  private let fm = FileManager.default
  static let reserve: Int64 = 192 * 1024 * 1024

  init(account: String, root: URL? = nil) {
    let base = root ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
      .appendingPathComponent(Bundle.main.bundleIdentifier ?? "cn.tboxos.desktop")
      .appendingPathComponent("PendingCapture", isDirectory: true)
    directory = base.appendingPathComponent(account, isDirectory: true).standardizedFileURL
  }

  func remaining() -> Int64? {
    var volume = directory
    volume.removeAllCachedResourceValues()
    if let value = try? volume.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
      .volumeAvailableCapacityForImportantUsage { return value }
    return (try? fm.attributesOfFileSystem(forPath: directory.path)[.systemFreeSize] as? NSNumber)?.int64Value
  }

  func allocate() throws -> URL {
    var folder = directory
    try fm.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    var settings = URLResourceValues()
    settings.isExcludedFromBackup = true
    try? folder.setResourceValues(settings)
    if let free = remaining(), free < Self.reserve + 64 * 1024 * 1024 {
      throw CaptureFailure("可用磁盘空间不足，请腾出至少 256 MB 后重试。")
    }
    let url = folder.appendingPathComponent(UUID().uuidString + ".mp4")
    try Data().write(to: marker(url), options: .withoutOverwriting)
    return url
  }

  private func marker(_ movie: URL) -> URL { movie.deletingPathExtension().appendingPathExtension("open") }

  // A lock survives account changes but is automatically released on process death.
  // Recovery must never offer a still-open movie from a session finishing on another queue.
  func beginWriting(_ movie: URL) throws -> FileHandle {
    guard owns(movie), let handle = FileHandle(forWritingAtPath: marker(movie).path),
          flock(handle.fileDescriptor, LOCK_EX | LOCK_NB) == 0 else {
      throw CaptureFailure("无法锁定临时录屏文件，请重新开始。")
    }
    return handle
  }

  private func inUse(_ movie: URL) -> Bool {
    guard let handle = FileHandle(forReadingAtPath: marker(movie).path) else { return false }
    defer { try? handle.close() }
    return flock(handle.fileDescriptor, LOCK_SH | LOCK_NB) != 0
  }

  func finish(_ movie: URL) {
    guard owns(movie) else { return }
    try? fm.removeItem(at: marker(movie))
  }

  func discard(_ movie: URL) throws {
    guard owns(movie), !inUse(movie) else { throw CaptureFailure("未找到可操作的当前账号录屏") }
    if fm.fileExists(atPath: movie.path) { try fm.removeItem(at: movie) }
    finish(movie)
  }

  private func owns(_ movie: URL) -> Bool {
    movie.pathExtension == "mp4" && movie.deletingLastPathComponent().standardizedFileURL.path == directory.standardizedFileURL.path &&
      UUID(uuidString: movie.deletingPathExtension().lastPathComponent) != nil
  }

  func pending() -> [Item] {
    let keys: Set<URLResourceKey> = [.fileSizeKey, .creationDateKey, .isRegularFileKey, .isSymbolicLinkKey]
    let files = (try? fm.contentsOfDirectory(at: directory, includingPropertiesForKeys: Array(keys), options: .skipsHiddenFiles)) ?? []
    return files.compactMap { url -> Item? in
      guard owns(url), let info = try? url.resourceValues(forKeys: keys), info.isRegularFile == true,
            info.isSymbolicLink != true, let size = info.fileSize, size > 0, !inUse(url) else { return nil }
      // Directory enumeration can canonicalize /var to /private/var. Use the same
      // parent URL as allocate() so the just-finished file matches its recovery item.
      return Item(url: directory.appendingPathComponent(url.lastPathComponent), date: info.creationDate ?? .distantPast, bytes: size,
                  interrupted: fm.fileExists(atPath: marker(url).path))
    }.sorted { $0.date > $1.date }
  }

  @available(macOS 12, *)
  static func playable(_ file: URL) async -> Bool {
    let asset = AVURLAsset(url: file)
    guard let tracks = try? await asset.loadTracks(withMediaType: .video), !tracks.isEmpty,
          let duration = try? await asset.load(.duration), duration.isNumeric, duration.seconds > 0 else { return false }
    return true
  }
}
