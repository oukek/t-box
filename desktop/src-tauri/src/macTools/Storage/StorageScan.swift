import Foundation
import CryptoKit
import UniformTypeIdentifiers

struct MacDiskRow: Identifiable {
  let url: URL
  let folder: Bool
  var files: Int = 0
  var bytes: Int64 = 0
  var allocated: Int64 = 0
  var id: String { url.path }
}

enum MacStorageScan {
  enum Kind: String, CaseIterable {
    case movie = "视频", image = "图片", sound = "音频", installer = "安装包", archive = "压缩包", document = "文稿", other = "其他"
    static func of(_ url: URL) -> Self {
      let suffix = url.pathExtension.lowercased()
      if ["pkg","dmg","mpkg","iso","xip"].contains(suffix) { return .installer }
      guard let type = UTType(filenameExtension: suffix) else { return .other }
      if type.conforms(to: .image) { return .image }
      if type.conforms(to: .movie) { return .movie }
      if type.conforms(to: .audio) { return .sound }
      if type.conforms(to: .archive) { return .archive }
      if type.conforms(to: .text) || type.conforms(to: .pdf) || ["pages","doc","docx","xlsx","xls","numbers","key","pptx"].contains(suffix) { return .document }
      return .other
    }
  }

  static let largeThreshold: Int64 = 50_000_000
  static let protectedBundles = Set(["app","bundle","framework","plugin","kext","xpc","photoslibrary","photolibrary",
    "aplibrary","xcodeproj","xcworkspace","xcarchive","backupbundle","sparsebundle","pvm","vmwarevm","musiclibrary"])

  private static let protectedNames = Set([".git", ".ssh", ".gnupg", ".aws", ".trash", ".trashes", "keychains", "mail",
    "mobilesync", "group containers", "containers"])

  static func allowed(_ url: URL) -> Bool {
    !url.pathComponents.contains { component in
      protectedNames.contains(component.lowercased()) || protectedBundles.contains((component as NSString).pathExtension.lowercased())
    }
  }

  static func normalized(_ input: [URL], job: MacScanJob? = nil) -> [URL] {
    var roots = [URL]()
    // A link chosen as a root must not turn its target into a removable
    // directory. Apply the same boundary as for descendants and final review.
    for url in input.sorted(by: { $0.path.count < $1.path.count }) {
      guard MacFileSafety.canonical(url) else {
        job?.progress.skip("跳过指向其他位置的目录链接")
        continue
      }
      if !roots.contains(where: { url.path == $0.path || MacFileSafety.inside(url, root: $0) }) { roots.append(url) }
    }
    return roots
  }

  static func scan(_ tool: MacTool, roots: [URL], job: MacScanJob, limit: Int = 300_000) throws -> MacScanReport {
    guard [.space, .large, .duplicates, .photos].contains(tool) else { throw MacReviewError.protected }
    var result = MacScanReport()
    var disk = [URL: MacDiskRow]()
    var files = [MacItem]()
    var sizes = [Int64: [MacItem]]()
    var candidates = 0
    var readable = false
    let roots = normalized(roots, job: job)
    job.progress.stage = tool == .space ? "统计磁盘占用" : "查找本地文件"
    rootLoop: for root in roots {
      try job.tick()
      guard let rootInfo = job.metadata(root, missing: "所选目录已不存在") else { continue }
      guard rootInfo.directory, !rootInfo.placeholder, tool == .space || allowed(root) else {
        job.progress.skip("跳过应用包、图库或受保护的数据目录")
        continue
      }
      let fd = open(root.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK)
      guard fd >= 0 else {
        let code = errno
        job.progress.skip(NSError(domain: NSPOSIXErrorDomain, code: Int(code)), at: root, otherwise: "目录不可用")
        continue
      }
      close(fd)
      guard let iterator = FileManager.default.enumerator(at: root, includingPropertiesForKeys: [],
        options: tool == .space ? [] : [.skipsHiddenFiles, .skipsPackageDescendants], errorHandler: { path, error in
          job.progress.skip(error, at: path, otherwise: "部分目录已变化或读取中断")
          return !Task.isCancelled
        }) else { job.progress.skip("目录不可用"); continue }
      readable = true
      var top = root
      var folder = true
      for case let file as URL in iterator {
        try job.tick(visit: true)
        guard let info = job.metadata(file, missing: "部分文件已变化或不可用") else {
          if file.hasDirectoryPath { iterator.skipDescendants() }
          continue
        }
        guard info.identity.device == rootInfo.identity.device,
          !info.link, !info.placeholder, !file.lastPathComponent.hasSuffix(".icloud") else {
          // On Darwin, skipDescendants() on a symlink or ordinary file can
          // suppress traversal of the *next* directory, including its errors.
          if info.directory { iterator.skipDescendants() }
          job.progress.skip("跳过链接、挂载点或云端占位文件")
          continue
        }
        if iterator.level == 1 { top = file; folder = info.directory }
        if info.directory {
          if tool != .space && (protectedBundles.contains(file.pathExtension.lowercased()) ||
            protectedNames.contains(file.lastPathComponent.lowercased())) {
            iterator.skipDescendants()
            job.progress.skip("跳过应用包、图库或受保护的数据目录")
          }
          continue
        }
        guard info.isFile else { continue }
        if tool == .space {
          if info.links > 1 && !job.visitOnce(info) { continue }
          let key = roots.count > 1 ? root : top
          if disk[key] == nil { disk[key] = .init(url: key, folder: roots.count > 1 || folder) }
          disk[key]?.files += 1
          disk[key]?.bytes += info.size
          disk[key]?.allocated += info.blocks * 512
          if disk.count > limit { job.progress.limited = true; break rootLoop }
          continue
        }
        guard info.size > 0 else { continue }
        if tool == .large && info.size <= largeThreshold { continue }
        if tool == .photos && Kind.of(file) != .image { continue }
        guard MacFileSafety.mayTrash(file, mark: info) else {
          job.progress.skip("跳过硬链接或受保护的文件")
          continue
        }
        candidates += 1
        if candidates > limit { job.progress.limited = true; break rootLoop }
        let item = MacItem(url: file, mark: info, group: tool == .large ? Kind.of(file).rawValue : "")
        if tool == .duplicates { sizes[info.size, default: []].append(item) }
        else { files.append(item) }
      }
    }
    guard readable || job.progress.access.count > 0 else { throw MacReviewError.noAccess }
    switch tool {
    case .space: result.disk = disk.values.sorted { $0.allocated > $1.allocated }
    case .large: result.items = files.sorted { $0.bytes > $1.bytes }
    case .duplicates:
      result.items = try duplicates(sizes, job: job)
      result.protectLast = true
    case .photos:
      result.items = try MacSimilar.local(files, job: job)
      result.protectLast = true
    default: break
    }
    result.progress = job.progress
    return result
  }

  static func digest(_ item: MacItem, job: MacScanJob) throws -> SHA256.Digest {
    guard item.unchanged else { throw MacReviewError.changed }
    let descriptor = open(item.id, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
    guard descriptor >= 0 else {
      let code = errno
      throw NSError(domain: NSPOSIXErrorDomain, code: Int(code), userInfo: [NSFilePathErrorKey: item.id])
    }
    let file = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
    defer { try? file.close() }
    var attributes = stat()
    guard fstat(descriptor, &attributes) == 0 && MacFileMark(attributes) == item.mark else { throw MacReviewError.changed }
    // A second data fork is not covered by the ordinary byte stream.
    // Skip these files rather than recommend them as exact duplicates.
    let fork = fgetxattr(descriptor, "com.apple.ResourceFork", nil, 0, 0, 0)
    guard fork == 0 || (fork < 0 && (errno == ENOATTR || errno == ENOTSUP)) else { throw MacReviewError.protected }
    var hash = SHA256()
    var read: Int64 = 0
    while let data = try file.read(upToCount: 512 * 1024), !data.isEmpty {
      try job.tick()
      read += Int64(data.count)
      guard read <= item.bytes else { throw MacReviewError.changed }
      hash.update(data: data)
    }
    guard read == item.bytes, item.unchanged else { throw MacReviewError.changed }
    return hash.finalize()
  }

  private static func duplicates(_ sizes: [Int64: [MacItem]], job: MacScanJob) throws -> [MacItem] {
    var results: [MacItem] = []
    var group = 0
    job.progress.stage = "核对同大小文件的内容"
    job.progress.total = sizes.values.reduce(0) { $0 + ($1.count > 1 ? $1.count : 0) }
    for bytes in sizes.keys.sorted(by: >) {
      guard let choices = sizes[bytes], choices.count > 1 else { continue }
      var matches: [SHA256.Digest: [MacItem]] = [:]
      for file in choices {
        defer { job.progress.completed += 1 }
        do {
          let key = try digest(file, job: job)
          matches[key, default: []].append(file)
        } catch is CancellationError { throw CancellationError() }
        catch { job.progress.skip(error, at: file.url, otherwise: "文件正在使用、已变化或不可读") }
      }
      for items in matches.values.filter({ $0.count > 1 }).sorted(by: { $0[0].id < $1[0].id }) {
        group += 1
        let ordered = items.sorted { left, right in
          let a = isCopy(left), b = isCopy(right)
          if a != b { return !a }
          return left.mark.date == right.mark.date ? left.id < right.id : left.mark.date < right.mark.date
        }
        for (i, var item) in ordered.enumerated() {
          item.group = "重复组 \(group)"
          item.detail = i == 0 ? "建议保留 · 优先原名和较早版本" : "内容一致"
          item.suggested = i != 0
          results.append(item)
        }
      }
    }
    return results
  }

  private static func isCopy(_ item: MacItem) -> Bool {
    let name = item.url.deletingPathExtension().lastPathComponent.lowercased()
    return name.contains("副本") || name.contains(" copy") || name.range(of: #"\(\d+\)$"#, options: .regularExpression) != nil
  }
}

