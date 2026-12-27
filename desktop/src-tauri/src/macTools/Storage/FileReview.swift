import AppKit
import Darwin

enum MacReviewError: LocalizedError {
  case unreadable, changed, protected, busy, noAccess, tooMany, folderSelection, installed
  var errorDescription: String? {
    switch self {
    case .unreadable: return "部分内容不可读，请检查目录权限"
    case .changed: return "文件已改变，请重新扫描"
    case .protected: return "受保护的项目不能直接处理"
    case .busy: return "请先正常退出相关应用，再重新扫描"
    case .noAccess: return "没有可扫描的目录，请重新选择可访问的普通文件夹。应用包、图库等受保护项目可能会被跳过。"
    case .folderSelection: return "请选择至少两个互不包含的文件夹"
    case .installed: return "此应用仍有其他安装副本，请保留关联文件"
    case .tooMany: return "项目过多，请缩小扫描范围"
    }
  }
}

struct MacFileMark: Hashable {
  struct Identity: Hashable {
    let device: dev_t
    let node: ino_t
  }

  let identity: Identity
  let size: Int64
  let blocks: Int64
  let mode: mode_t
  let links: nlink_t
  let owner: uid_t
  let modified: timespec
  let changed: timespec
  let flags: UInt32
  var isFile: Bool { mode & S_IFMT == S_IFREG }
  var directory: Bool { mode & S_IFMT == S_IFDIR }
  var link: Bool { mode & S_IFMT == S_IFLNK }
  var placeholder: Bool { flags & UInt32(SF_DATALESS) != 0 }
  var date: Date { Date(timeIntervalSince1970: Double(modified.tv_sec)) }

  init(_ value: stat) {
    identity = .init(device: value.st_dev, node: value.st_ino)
    size = value.st_size
    blocks = value.st_blocks
    mode = value.st_mode
    links = value.st_nlink
    owner = value.st_uid
    modified = value.st_mtimespec
    changed = value.st_ctimespec
    flags = value.st_flags
  }

  static func read(_ url: URL) -> Self? { try? checked(url) }

  static func checked(_ url: URL) throws -> Self {
    guard url.isFileURL else { throw MacReviewError.protected }
    var entry = stat()
    guard lstat(url.path, &entry) == 0 else {
      let code = errno
      throw NSError(domain: NSPOSIXErrorDomain, code: Int(code), userInfo: [NSFilePathErrorKey: url.path])
    }
    return Self(entry)
  }

  func hash(into hasher: inout Hasher) {
    hasher.combine(identity)
    hasher.combine(mode)
    hasher.combine(size)
    hasher.combine(links)
    hasher.combine(owner)
    hasher.combine(modified.tv_sec)
    hasher.combine(modified.tv_nsec)
    hasher.combine(changed.tv_sec)
    hasher.combine(changed.tv_nsec)
    hasher.combine(flags)
  }

  static func == (a: Self, b: Self) -> Bool {
    a.identity == b.identity && a.mode == b.mode && a.size == b.size && a.links == b.links &&
      a.modified.tv_sec == b.modified.tv_sec && a.modified.tv_nsec == b.modified.tv_nsec &&
      a.changed.tv_sec == b.changed.tv_sec && a.changed.tv_nsec == b.changed.tv_nsec &&
      a.owner == b.owner && a.flags == b.flags
  }
}

struct MacScanProgress {
  var stage = "正在扫描"
  var visits = 0
  var skipped = 0
  var total = 0
  var completed = 0
  var limited = false
  var issues = [String]()
  var access = MacFileAccessIssues()
  mutating func skip(_ reason: String) {
    skipped += 1
    if issues.count < 12 && !issues.contains(reason) { issues.append(reason) }
  }
}

/// One scan instance per job. Callbacks are throttled to avoid sending a main
/// queue update for each directory entry. Path names stay in the native process.
final class MacScanJob {
  var progress = MacScanProgress()
  var onProgress: (MacScanProgress) -> Void = { _ in }
  private var lastUpdate = -TimeInterval.infinity
  private(set) var visited = Set<MacFileMark.Identity>()

  func tick(visit: Bool = false) throws {
    try Task.checkCancellation()
    if visit { progress.visits += 1 }
    let now = ProcessInfo.processInfo.systemUptime
    if now - lastUpdate > 0.16 {
      lastUpdate = now
      onProgress(progress)
    }
  }

  func visitOnce(_ mark: MacFileMark) -> Bool { visited.insert(mark.identity).inserted }
}

struct MacItem: Identifiable {
  let url: URL
  let mark: MacFileMark
  let bytes: Int64
  let allocated: Int64
  let fingerprint: Int?
  var group: String
  var detail: String
  var cautious: Bool
  var blockedBy: Set<String>
  var suggested: Bool
  var pixelCount: Int = 0
  var database = false
  var association: MacAppAssociation?
  var id: String { url.path }
  var name: String { url.lastPathComponent }
  var unchanged: Bool { MacFileMark.read(url) == mark && MacFileSafety.canonical(url) }

  init(url: URL, mark: MacFileMark, group: String, detail: String = "", cautious: Bool = false,
       blockedBy: Set<String> = [], suggested: Bool = false, footprint: MacFileSafety.Tree? = nil) {
    self.url = url
    self.mark = mark
    self.group = group
    self.detail = detail
    self.cautious = cautious
    self.blockedBy = blockedBy
    self.suggested = suggested
    self.bytes = footprint?.bytes ?? mark.size
    self.allocated = footprint?.allocated ?? mark.blocks * 512
    self.fingerprint = footprint?.fingerprint
  }
}

struct MacScanReport {
  var items: [MacItem] = []
  var progress = MacScanProgress()
  var disk: [MacDiskRow] = []
  var protectLast = false
  var managed = [MacManagedComponent]()

  func validSelection(_ ids: Set<String>) -> Bool {
    guard !ids.isEmpty, ids.isSubset(of: Set(items.map(\.id))) else { return false }
    guard protectLast else { return true }
    let affected = Set(items.lazy.filter { ids.contains($0.id) }.map(\.group))
    return Dictionary(grouping: items.filter { affected.contains($0.group) }, by: \.group).values.allSatisfy { group in
      group.contains { !ids.contains($0.id) && $0.unchanged }
    }
  }
}

enum MacFileSafety {
  struct Tree {
    let bytes: Int64
    let allocated: Int64
    let fingerprint: Int
  }

  static func canonical(_ url: URL) -> Bool {
    url.isFileURL && url.standardizedFileURL.path == url.path && url.resolvingSymlinksInPath().path == url.path
  }

  static func inside(_ url: URL, root: URL) -> Bool {
    url.path.hasPrefix(root.path == "/" ? "/" : root.path + "/") && url.path != root.path
  }

  static func isReservedHomeFolder(_ url: URL) -> Bool {
    let home = FileManager.default.homeDirectoryForCurrentUser.standardizedFileURL.path
    let reserved = ["Library", "Desktop", "Documents", "Downloads", "Music", "Movies", "Pictures", "Applications", "Public", "Sites"]
    return url.deletingLastPathComponent().path == home &&
      (reserved.contains(url.lastPathComponent) || url.lastPathComponent.hasPrefix("."))
  }

  static func mayTrash(_ url: URL, mark: MacFileMark) -> Bool {
    let home = FileManager.default.homeDirectoryForCurrentUser.standardizedFileURL.path
    if mark.directory && isReservedHomeFolder(url) { return false }
    guard !mark.placeholder, !mark.link, mark.isFile || mark.directory, !mark.isFile || mark.links == 1,
      url.pathComponents.count > 2, url.path != home, url.path != home + "/Library",
      !url.pathComponents.contains(".Trash"), !url.pathComponents.contains(".Trashes"),
      !url.pathComponents.contains(".git"), !url.pathComponents.contains(".ssh"),
      !url.pathComponents.contains(where: { $0.lowercased().hasSuffix(".photoslibrary") }),
      !["/System/", "/bin/", "/sbin/", "/usr/", "/private/", "/dev/", "/Library/Apple/"].contains(where: url.path.hasPrefix),
      !url.path.hasPrefix(Bundle.main.bundleURL.path + "/"), url.path != Bundle.main.bundleURL.path else { return false }
    return true
  }

  /// Directory candidates are measured twice. The second traversal must match
  /// the first, including hidden children. Links are never followed.
  static func measure(_ url: URL, root: MacFileMark, job: MacScanJob,
                      inspect: ((URL, MacFileMark) throws -> Void)? = nil) throws -> Tree {
    guard root.directory, !root.placeholder, canonical(url) else { throw MacReviewError.protected }
    var hasher = Hasher()
    var bytes: Int64 = 0
    var allocated: Int64 = 0
    var stack = [url]
    var pending = 0
    while let path = stack.popLast() {
      try job.tick()
      guard canonical(path) else { throw MacReviewError.changed }
      let files = try FileManager.default.contentsOfDirectory(atPath: path.path).sorted()
      pending += files.count
      if pending > 1_000_000 { throw MacReviewError.tooMany }
      for name in files {
        try job.tick(visit: true)
        let child = path.appendingPathComponent(name, isDirectory: false)
        let info = try MacFileMark.checked(child)
        guard info.identity.device == root.identity.device, !info.placeholder,
          !name.hasSuffix(".icloud") else { throw MacReviewError.unreadable }
        try inspect?(child, info)
        hasher.combine(child.path)
        hasher.combine(info)
        if info.directory { stack.append(child) }
        else if info.isFile {
          bytes += info.size
          if info.links == 1 { allocated += info.blocks * 512 }
        } else if !info.link { throw MacReviewError.protected }
      }
    }
    guard MacFileMark.read(url) == root else { throw MacReviewError.changed }
    return Tree(bytes: bytes, allocated: allocated, fingerprint: hasher.finalize())
  }

  static func candidate(_ url: URL, group: String, detail: String, job: MacScanJob, cautious: Bool = false,
                        blockedBy: Set<String> = [], suggested: Bool = false) throws -> MacItem? {
    guard let mark = job.metadata(url) else { return nil }
    guard mayTrash(url, mark: mark), canonical(url) else {
      job.progress.skip("跳过受保护路径、链接或云端占位文件")
      return nil
    }
    try job.tick(visit: true)
    do {
      let tree = mark.directory ? try measure(url, root: mark, job: job) : nil
      return MacItem(url: url, mark: mark, group: group, detail: detail, cautious: cautious,
        blockedBy: blockedBy, suggested: suggested, footprint: tree)
    } catch is CancellationError { throw CancellationError() }
    catch { job.progress.skip(error, at: url, otherwise: "部分目录内容已改变或包含占位文件"); return nil }
  }

  static func validate(_ item: MacItem, job: MacScanJob, removed: Set<String> = []) throws {
    guard mayTrash(item.url, mark: item.mark), item.unchanged else { throw MacReviewError.changed }
    try item.association?.validate(removed: removed)
    if item.database && MacBrowserRules.hasJournals(item.url) { throw MacReviewError.busy }
    if item.mark.directory {
      let current = try measure(item.url, root: item.mark, job: job)
      guard current.fingerprint == item.fingerprint else { throw MacReviewError.changed }
    }
  }
}

/// Only accepts candidates returned by this session's native scan. No permanent
/// deletion fallback, even when the disk does not implement a Trash.
enum MacTrash {
  struct Result {
    var moved = Set<String>()
    var bytes: Int64 = 0
    var failures = [String]()
    var access = MacFileAccessIssues()
    var stopped = false
  }

  static func commit(_ report: MacScanReport, selected: Set<String>, job: MacScanJob,
                     running: () -> Set<String> = { Set(NSWorkspace.shared.runningApplications.compactMap(\.bundleIdentifier)) },
                     move: (URL) throws -> Void = { url in try FileManager.default.trashItem(at: url, resultingItemURL: nil) }) -> Result {
    var outcome = Result()
    guard report.validSelection(selected) else {
      outcome.failures = ["文件状态已变化，或同组未保留原件。请重新扫描。"]
      return outcome
    }
    let keepers = report.protectLast ? Dictionary(grouping: report.items.filter { !selected.contains($0.id) }, by: \.group) : [:]
    let chosen = report.items.filter { selected.contains($0.id) }
    job.progress.total = chosen.count
    job.progress.stage = "再次核对并移到废纸篓"
    for item in chosen {
      defer { job.progress.completed += 1 }
      do {
        try job.tick()
        try MacFileSafety.validate(item, job: job, removed: outcome.moved)
        if report.protectLast {
          guard let survivor = keepers[item.group]?.first(where: \.unchanged) else { throw MacReviewError.changed }
          try MacFileSafety.validate(survivor, job: job)
        }
        if !item.blockedBy.isEmpty, !running().isDisjoint(with: item.blockedBy) { throw MacReviewError.busy }
        try Task.checkCancellation()
        guard item.unchanged else { throw MacReviewError.changed }
        try move(item.url)
        outcome.moved.insert(item.id)
        outcome.bytes += item.bytes
      } catch is CancellationError {
        outcome.stopped = true
        break
      } catch {
        if let denial = MacFileAccessIssues.denial(error) { outcome.access.add(item.url, denial: denial, modifyingApp: true) }
        let message = (error as? MacReviewError)?.localizedDescription ?? "无法移到废纸篓，请检查权限或磁盘状态"
        outcome.failures.append(item.name + " · " + message)
      }
    }
    return outcome
  }
}

