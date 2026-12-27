import AppKit

enum MacTrashLimit: Int, CaseIterable, Identifiable {
  case off = 0, always = 1, small = 500, medium = 1000, large = 2000
  var id: Int { rawValue }
  var title: String {
    switch self {
    case .off: return "关闭"
    case .always: return "每次放入"
    case .small: return "500 MB"
    case .medium: return "1 GB"
    case .large: return "2 GB"
    }
  }
  var bytes: Int64? { rawValue > 1 ? Int64(rawValue) * 1_000_000 : nil }
}

struct MacTrashChange {
  var identities = Set<MacFileMark.Identity>()
  var apps = [MacInstalledApp]()
  var remind = false
  var bytes: Int64 = 0
  var incomplete = false

  /// Initial snapshot establishes a baseline. Existing contents must never
  /// generate an uninstall notification when switching accounts or relaunching.
  static func inspect(_ folder: URL, previous: Set<MacFileMark.Identity>?, limit: MacTrashLimit, residual: Bool) throws -> Self {
    let root = try MacFileMark.checked(folder)
    guard root.directory, !root.placeholder, MacFileSafety.canonical(folder) else {
      throw MacReviewError.noAccess
    }
    let names = try FileManager.default.contentsOfDirectory(atPath: folder.path)
    var result = Self()
    var files = [(URL, MacFileMark)]()
    var added = false
    for name in names where name != ".DS_Store" {
      try Task.checkCancellation()
      let entry = folder.appendingPathComponent(name, isDirectory: false)
      guard let mark = MacFileMark.read(entry), mark.identity.device == root.identity.device else { continue }
      result.identities.insert(mark.identity)
      guard let previous else { continue }
      if limit.bytes != nil { files.append((entry, mark)) }
      guard !previous.contains(mark.identity) else { continue }
      added = true
      if residual && mark.directory, let app = MacInstalledApp.read(entry) { result.apps.append(app) }
    }
    guard added else { return result }
    if let threshold = limit.bytes {
      let job = MacScanJob()
      for (file, mark) in files {
        try Task.checkCancellation()
        if mark.directory {
          do { result.bytes += try MacFileSafety.measure(file, root: mark, job: job).allocated }
          catch is CancellationError { throw CancellationError() }
          catch { result.incomplete = true }
        } else if mark.isFile && !mark.placeholder && mark.links == 1 { result.bytes += mark.blocks * 512 }
        if result.bytes >= threshold { break }
      }
      result.remind = result.bytes >= threshold
    } else { result.remind = limit == .always }
    return result
  }
}

@MainActor
final class MacTrashWatch: ObservableObject {
  @Published private(set) var limit = MacTrashLimit.off
  @Published private(set) var residual = false
  @Published private(set) var issue = ""
  private(set) var needsAccess = false
  @Published private(set) var preparing = false
  @Published private(set) var pending = [MacInstalledApp]()
  @Published private(set) var snoozedUntil: Date?
  private var preferences: MacPreferences?
  private let folder: URL
  private var source: DispatchSourceFileSystemObject?
  private var worker: Task<Void, Never>?
  private var previous: Set<MacFileMark.Identity>?
  private var revision = UUID()
  private var dirty = false
  var alert: ((MacTrashChange) -> Void)?
  var running: Bool { source != nil }

  init(home: URL = FileManager.default.homeDirectoryForCurrentUser) {
    folder = home.resolvingSymlinksInPath().appendingPathComponent(".Trash", isDirectory: true)
  }

  deinit { worker?.cancel(); source?.cancel() }

  func configure(_ preferences: MacPreferences?) {
    stop()
    self.preferences = preferences
    pending = []
    snoozedUntil = nil
    limit = MacTrashLimit(rawValue: preferences?.integer("trash.limit") ?? 0) ?? .off
    residual = preferences?.flag("trash.residual") == true
    listen()
  }

  func save(_ limit: MacTrashLimit, residual: Bool) {
    guard let preferences else { return }
    self.limit = limit
    self.residual = residual
    preferences.set("trash.limit", limit.rawValue)
    preferences.set("trash.residual", residual)
    if !residual { pending = [] }
    stop()
    snoozedUntil = nil
    listen()
  }

  func stop() {
    source?.cancel()
    source = nil
    preparing = false
    revision = UUID()
    worker?.cancel()
    worker = nil
    previous = nil
    dirty = false
    needsAccess = false
    issue = ""
  }

  func recheck() { stop(); listen() }
  func snooze() { snoozedUntil = Date().addingTimeInterval(3600) }
  func dismissPending() { pending = [] }

  private func unavailable(_ ticket: UUID, denial: MacFileAccessIssues.Denial?) {
    guard ticket == revision else { return }
    stop()
    needsAccess = denial == .policy
    switch denial {
    case .policy: issue = "当前无法访问废纸篓。已调整访问范围时，请先重新检查。"
    case .filesystem: issue = "废纸篓目录的读写权限受限，请检查该目录的所有者和权限。"
    case nil: issue = "废纸篓暂时不可用，提醒已暂停。目录恢复后可重新检查。"
    }
  }

  private func listen() {
    guard preferences != nil, limit != .off || residual else { return }
    let ticket = revision
    let fd = open(folder.path, O_EVTONLY | O_NOFOLLOW | O_CLOEXEC | O_DIRECTORY)
    guard fd != -1 else {
      let code = errno
      unavailable(ticket, denial: MacFileAccessIssues.denial(NSError(domain: NSPOSIXErrorDomain, code: Int(code))))
      return
    }
    let source = DispatchSource.makeFileSystemObjectSource(fileDescriptor: fd,
      eventMask: [.write, .delete, .rename, .revoke], queue: .main)
    source.setCancelHandler { close(fd) }
    source.setEventHandler { [weak self] in
      guard let self, self.revision == ticket, let change = self.source?.data else { return }
      if !change.intersection([.rename, .delete, .revoke]).isEmpty {
        self.stop()
        self.issue = "废纸篓已变化，请重新开启提醒。"
      } else { self.sample() }
    }
    self.source = source
    preparing = true
    source.resume()
    sample()
  }

  private func sample() {
    if worker != nil { dirty = true; return }
    let ticket = revision
    let (folder, last, limit, residual) = (folder, previous, limit, residual)
    // Establish the baseline promptly even while other apps are building.
    // Coalesce later changes, and never run two directory walks at once.
    worker = Task.detached(priority: .utility) { [weak self] in
      if last != nil { try? await Task.sleep(nanoseconds: 450_000_000) }
      guard !Task.isCancelled else { return }
      do {
        let change = try MacTrashChange.inspect(folder, previous: last, limit: limit, residual: residual)
        if !Task.isCancelled { await self?.finish(ticket, change) }
      } catch {
        if !Task.isCancelled { await self?.unavailable(ticket, denial: MacFileAccessIssues.denial(error)) }
      }
    }
  }

  private func finish(_ ticket: UUID, _ change: MacTrashChange) {
    guard ticket == revision else { return }
    worker = nil
    previous = change.identities
    if preparing { preparing = false }
    issue = change.incomplete ? "部分废纸篓内容不可读，阈值仅计算可读取的部分。" : ""
    pending.removeAll { !change.identities.contains($0.mark.identity) }
    if !change.apps.isEmpty {
      pending = Array((pending + change.apps).suffix(64))
    }
    if (change.remind || !change.apps.isEmpty), (snoozedUntil ?? .distantPast) < Date() { alert?(change) }
    if dirty { dirty = false; sample() }
  }
}

