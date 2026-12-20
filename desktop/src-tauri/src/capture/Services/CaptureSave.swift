import AppKit
import UniformTypeIdentifiers

enum CaptureSave {
  static func filename(video: Bool, at date: Date = Date()) -> String {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.dateFormat = "yyyyMMdd-HHmmss"
    return (video ? "方舟录屏-" : "方舟截图-") + formatter.string(from: date) + (video ? ".mp4" : ".png")
  }

  @MainActor
  static func panel(video: Bool, at date: Date = Date()) -> NSSavePanel {
    let panel = NSSavePanel()
    panel.title = video ? "保存录屏" : "保存截图"
    panel.nameFieldStringValue = filename(video: video, at: date)
    panel.allowedContentTypes = [video ? .mpeg4Movie : .png]
    panel.canCreateDirectories = true
    panel.isExtensionHidden = false
    panel.level = .floating
    return panel
  }

  /// Stage a complete independent file on the destination volume before replacing anything.
  /// Cancellation, insufficient space and unplugged disks leave the private original intact.
  static func copyMovie(_ source: URL, to destination: URL, cancelled: () -> Bool = { false }) throws {
    let fm = FileManager.default
    guard source.resolvingSymlinksInPath() != destination.resolvingSymlinksInPath() else {
      throw CaptureFailure("请选择其他保存位置")
    }
    let tmp = destination.deletingLastPathComponent().appendingPathComponent(".ark-\(UUID().uuidString).mp4")
    defer { try? fm.removeItem(at: tmp) }
    // URL.resourceValues may still cache a sample taken while the file was growing.
    let bytes = try size(of: source)
    guard bytes > 0 else { throw CaptureFailure("录屏没有可保存的内容") }
    guard !cancelled() else { throw CancellationError() }
    // APFS clones locally without duplicating large recordings. A cross-volume
    // export is cancellable between chunks, including on disconnect or sign-out.
    if clonefile(source.path, tmp.path, 0) != 0 {
      try Data().write(to: tmp, options: .withoutOverwriting)
      let reader = try FileHandle(forReadingFrom: source)
      defer { try? reader.close() }
      let writer = try FileHandle(forWritingTo: tmp)
      defer { try? writer.close() }
      while true {
        guard !cancelled() else { throw CancellationError() }
        guard let data = try reader.read(upToCount: 2 * 1024 * 1024), !data.isEmpty else { break }
        try writer.write(contentsOf: data)
      }
      try writer.synchronize()
    }
    let staged = try size(of: tmp)
    guard staged == bytes else { throw CaptureFailure("视频写入不完整，请重试") }
    guard !cancelled() else { throw CancellationError() }
    // Both names reside in the same directory. rename(2) atomically commits an
    // overwrite already confirmed by NSSavePanel, without touching the source.
    if rename(tmp.path, destination.path) != 0 { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
  }

  static func size(of url: URL) throws -> Int {
    let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
    return (attributes[.size] as? NSNumber)?.intValue ?? 0
  }
}
