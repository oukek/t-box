import AppKit

enum MacReviewRequest {
  case files(MacTool, [URL])
  case folders([URL])
  case cleanup(Set<MacCleanupArea>)
  case browsers
  case applications([MacInstalledApp], residual: Bool)

  var label: String {
    switch self {
    case .files(_, let urls):
      return urls.count == 1 ? (urls.first?.path as NSString?)?.abbreviatingWithTildeInPath ?? "" : "已选 \(urls.count) 个文件夹"
    case .folders(let urls): return "整目录比对 · \(urls.count) 个文件夹"
    case .cleanup(let areas): return "\(areas.count) 类本机文件"
    case .browsers: return "浏览器本地资料"
    case .applications(let apps, let residual): return residual ? "卸载残留" : "已选 \(apps.count) 个应用"
    }
  }

  func execute(_ job: MacScanJob, running: Set<String>) throws -> MacScanReport {
    switch self {
    case .files(let mode, let roots): return try MacStorageScan.scan(mode, roots: roots, job: job)
    case .folders(let urls): return try MacFolderComparison.scan(urls, job: job)
    case .cleanup(let areas): return try MacCleanupRules(running: running).scan(areas, job: job)
    case .browsers: return try MacBrowserRules(running: running).scan(job: job)
    case .applications(let apps, let residual): return try MacUninstallRules().scan(apps, residual: residual, job: job)
    }
  }
}

@MainActor
final class MacReviewSession: ObservableObject {
  enum Sheet: Identifiable {
    case issues(MacScanProgress), rescan
    case confirm, result(MacTrash.Result), details([String]), preview(MacItem), preferences, browserGuide, components
    var id: String {
      switch self {
      case .issues: return "issues"
      case .rescan: return "rescan"
      case .confirm: return "confirm"
      case .result: return "result"
      case .details: return "details"
      case .preview(let entry): return entry.id
      case .preferences: return "preferences"
      case .components: return "components"
      case .browserGuide: return "browserGuide"
      }
    }
  }

  @Published private(set) var request: MacReviewRequest?
  @Published private(set) var report: MacScanReport?
  @Published private(set) var progress: MacScanProgress?
  @Published private(set) var selection = Set<String>()
  @Published private(set) var groups = [String]()
  @Published private(set) var selectedBytes: Int64 = 0
  @Published private(set) var working = false
  @Published private(set) var stopping = false
  @Published private(set) var history = [MacPreferences.Summary]()
  @Published private(set) var elapsed: TimeInterval = 0
  @Published var sheet: Sheet?
  @Published private(set) var returnedFromSettings = false
  @Published var areas = MacCleanupArea.defaults
  @Published var remember = false
  @Published var notice = ""
  private(set) var previous: [MacReviewRequest] = []
  private(set) var totalBytes: Int64 = 0
  private(set) var hasSuggestions = false
  private var counts = [String: Int]()
  private var selectedCounts = [String: Int]()
  private var worker: Task<Void, Never>?
  private var generation = UUID()
  private var preferences: MacPreferences?
  private var started = Date()
  var pick: ((_ wholeFolders: Bool) -> Void)?
  var changed: (() -> Void)?
  var comparingFolders: Bool { if case .folders = request { return true }; return false }
  var hasPrevious: Bool { !previous.isEmpty }
  var selected: [MacItem] { report?.items.filter { selection.contains($0.id) } ?? [] }

  deinit { worker?.cancel() }

  func configure(_ preferences: MacPreferences?) {
    reset()
    self.preferences = preferences
    history = preferences?.recent() ?? []
    remember = preferences?.flag("remember") == true
    let stored = Set((preferences?.strings("cleanAreas") ?? []).compactMap(MacCleanupArea.init(rawValue:)))
    areas = remember && !stored.isEmpty ? stored : MacCleanupArea.defaults
  }

  func setScope(_ scope: Set<MacCleanupArea>, remember: Bool) {
    guard !scope.isEmpty else { return }
    self.remember = remember
    areas = scope
    preferences?.set("remember", remember)
    preferences?.set("cleanAreas", remember ? scope.map(\.rawValue) : nil)
    sheet = nil
  }

  func reset() {
    generation = UUID()
    returnedFromSettings = false
    worker?.cancel()
    worker = nil
    previous = []
    request = nil
    progress = nil
    working = false
    stopping = false
    sheet = nil
    notice = ""
    replace(nil)
  }

  private func replace(_ value: MacScanReport?) {
    report = value
    selection = []
    selectedBytes = 0
    groups = []
    totalBytes = 0
    hasSuggestions = false
    counts = [:]
    selectedCounts = [:]
    guard let value else { return }
    var names = [String]()
    for item in value.items {
      totalBytes += item.bytes
      if item.suggested { hasSuggestions = true }
      if counts[item.group] == nil { names.append(item.group) }
      counts[item.group, default: 0] += 1
    }
    groups = names
  }

  func toggle(_ item: MacItem) {
    if selection.contains(item.id) {
      selectedCounts[item.group, default: 0] -= 1
      selection.remove(item.id)
      selectedBytes -= item.bytes
    } else {
      guard report?.protectLast != true || (selectedCounts[item.group] ?? 0) + 1 < (counts[item.group] ?? 0) else {
        sheet = .details(["每组至少保留一份。请先取消另一份文件的勾选。"])
        return
      }
      selectedCounts[item.group, default: 0] += 1
      selection.insert(item.id)
      selectedBytes += item.bytes
    }
  }

  func chooseSuggested(_ enable: Bool) {
    var ids = Set<String>(), buckets = [String: Int]()
    var bytes: Int64 = 0
    if enable, let report {
      for item in report.items where item.suggested && !item.cautious {
        if report.protectLast && (buckets[item.group] ?? 0) + 1 >= (counts[item.group] ?? 0) { continue }
        buckets[item.group, default: 0] += 1
        ids.insert(item.id)
        bytes += item.bytes
      }
    }
    selection = ids
    selectedCounts = buckets
    selectedBytes = bytes
  }

  func cancel() {
    worker?.cancel()
    if working { stopping = true }
    else { reset() }
  }

  // Returning from Settings is not consent to repeat any file operation.
  // Offer a new read-only scan within the original account and scope only.
  func permissionReturn() -> () -> Void {
    let ticket = generation
    return { [weak self] in
      guard let self, self.generation == ticket, self.request != nil, self.report != nil,
        self.progress == nil, !self.working else { return }
      self.returnedFromSettings = true
    }
  }

  func rescan(discardSelection: Bool = false) {
    guard let request, progress == nil, !working else { return }
    guard selection.isEmpty || discardSelection else { sheet = .rescan; return }
    start(request, keepPath: true)
  }

  func goBack() {
    guard let last = previous.popLast() else { return }
    start(last, keepPath: true)
  }

  func descend(_ row: MacDiskRow) {
    guard row.folder, let request else { return }
    previous.append(request)
    start(.files(.space, [row.url]), keepPath: true)
  }

  private func begin() -> (UUID, MacScanJob) {
    worker?.cancel()
    generation = UUID()
    returnedFromSettings = false
    let current = generation
    let job = MacScanJob()
    job.onProgress = { [weak self] snapshot in
      DispatchQueue.main.async {
        if let self, self.generation == current, self.progress != nil { self.progress = snapshot }
      }
    }
    started = Date()
    notice = ""
    sheet = nil
    stopping = false
    progress = MacScanProgress()
    return (current, job)
  }

  func start(_ action: MacReviewRequest, keepPath: Bool = false) {
    guard !working else { return }
    let (current, job) = begin()
    if !keepPath { previous = [] }
    request = action
    replace(nil)
    let running = Set(NSWorkspace.shared.runningApplications.compactMap(\.bundleIdentifier))
    worker = Task.detached(priority: .utility) { [weak self] in
      do {
        let output = try action.execute(job, running: running)
        try Task.checkCancellation()
        await self?.finish(current, output: output)
      } catch {
        if !Task.isCancelled {
          await self?.finish(current, issue: (error as? MacReviewError)?.localizedDescription ?? "扫描未完成，请检查目录权限后重试")
        }
      }
    }
  }

  private func finish(_ id: UUID, output: MacScanReport? = nil, issue: String? = nil) {
    guard id == generation else { return }
    worker = nil
    elapsed = -started.timeIntervalSinceNow
    progress = nil
    replace(output)
    if let issue { sheet = .details([issue]) }
  }

  func confirmRemoval() {
    guard case .confirm = sheet, let report, !selection.isEmpty, progress == nil else { return }
    let (current, job) = begin()
    let ids = selection
    working = true
    worker = Task.detached(priority: .utility) { [weak self] in
      let outcome = MacTrash.commit(report, selected: ids, job: job)
      await self?.finishRemoval(current, result: outcome)
    }
  }

  private func finishRemoval(_ id: UUID, result: MacTrash.Result) {
    guard generation == id else { return }
    var next = report
    next?.items.removeAll { result.moved.contains($0.id) }
    if next?.protectLast == true {
      let totals = (next?.items ?? []).reduce(into: [String: Int]()) { $0[$1.group, default: 0] += 1 }
      next?.items.removeAll { (totals[$0.group] ?? 0) < 2 }
    }
    replace(next)
    preferences?.record(result)
    history = preferences?.recent() ?? []
    elapsed = -started.timeIntervalSinceNow
    worker = nil
    progress = nil
    working = false
    stopping = false
    sheet = .result(result)
    if !result.moved.isEmpty { changed?() }
  }
}

