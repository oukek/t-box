import AppKit
import FinderSync
import UniformTypeIdentifiers

@available(macOS 12, *)
@MainActor
final class FinderController: NSObject, ObservableObject {
  private let mailbox: FinderMailbox?
  private let clipboard: FinderClipboard
  private let worker: FinderWorker
  private let notice = MacReminderPanel()
  private var progressPanel: FinderProgressPanel?
  private var transferTask: Task<Result<[URL], Error>, Never>?
  private var scope = UUID()
  private var listening = false
  private var queue = [FinderRequest]()
  private var panel: NSOpenPanel?
  @Published private(set) var formats: [String]
  @Published private(set) var enabled = false
  @Published private(set) var openingSettings = false
  @Published private(set) var working = ""
  @Published private(set) var progress: Double?
  @Published private(set) var cancelling = false
  var openSettings: (() -> Void)?
  var openPermissions: (() -> Void)?
  var canConfigure: Bool { mailbox != nil }
  var active: Bool { !working.isEmpty }

  init(mailbox: FinderMailbox? = .shared, board: NSPasteboard = .general,
       executable: URL? = Bundle.main.executableURL) {
    self.mailbox = mailbox
    formats = mailbox?.formats ?? FinderFormats.defaults
    clipboard = FinderClipboard(board: board)
    worker = FinderWorker(executable: executable)
    super.init()
  }

  func start() {
    guard !listening, let mailbox else { return }
    listening = true
    DistributedNotificationCenter.default().addObserver(self, selector: #selector(receive),
      name: mailbox.notification, object: nil, suspensionBehavior: .deliverImmediately)
    receive()
  }

  @objc private func receive() {
    guard let mailbox else { return }
    let pending = mailbox.take()
    for request in pending { submit(request) }
  }

  func reset() {
    scope = UUID()
    panel?.cancel(nil)
    panel = nil
    clipboard.reset()
    queue.removeAll()
    notice.close()
    progressPanel?.close()
    progressPanel = nil
    if active { cancel() }
  }

  func refresh() {
    enabled = mailbox != nil && FIFinderSyncController.isExtensionEnabled
    formats = mailbox?.formats ?? FinderFormats.defaults
  }

  func manage() {
    let window = NSApp.keyWindow ?? NSApp.mainWindow
    let open: () -> Void = { [weak self, weak window] in
      MacSettings.open(.finder, from: window, active: FIFinderSyncController.isExtensionEnabled) { [weak self] in self?.refresh() }
    }
    guard canConfigure, !openingSettings else { return }
    guard !FIFinderSyncController.isExtensionEnabled else {
      open()
      return
    }
    openingSettings = true
    let current = scope
    Task { [weak self, weak window] in
      let registered = await Task.detached { FinderRegistration.register() }.value
      guard let self else { return }
      self.openingSettings = false
      guard self.scope == current, let window, window.isVisible, !window.isMiniaturized else { return }
      open()
      if !registered {
        self.fail(FinderIssue("如果列表里没有方舟，请移入「应用程序」后重新打开"))
      }
    }
  }

  func save(_ list: [String]) throws {
    guard let mailbox else { throw FinderIssue("请从完整的方舟安装包打开访达设置") }
    guard FinderFormats.valid(list) else { throw FinderIssue("请保留 1 至 12 个不同的有效后缀") }
    do { try mailbox.save(list) } catch { throw FinderIssue("无法保存后缀，请检查访达扩展") }
    formats = list
  }

  func choose(_ action: FinderRequest.Action, in window: NSWindow?, suffix: String? = nil) {
    guard let window, panel == nil, window.attachedSheet == nil else { return }
    let chooser = NSOpenPanel()
    chooser.canChooseDirectories = action != .extract && action != .image
    chooser.canChooseFiles = action != .create && action != .paste
    chooser.canCreateDirectories = !chooser.canChooseFiles
    chooser.allowsMultipleSelection = [.archive, .cut, .image].contains(action)
    chooser.resolvesAliases = false
    switch action {
    case .archive: chooser.prompt = "压缩为 ZIP"; chooser.message = "选择文件或文件夹，压缩包将保存在第一项旁边。"
    case .image:
      chooser.prompt = "压缩图片"
      chooser.message = "选择最多 100 张 PNG 或 JPEG。自动优化并在原图旁保存较小的副本。"
      chooser.allowedContentTypes = [.png, .jpeg]
    case .extract: chooser.prompt = "解压"; chooser.allowedContentTypes = [.zip]
    case .create: chooser.prompt = "在此新建 ." + (suffix ?? "")
    case .cut: chooser.prompt = "剪切"
    case .paste: chooser.prompt = "粘贴到这里"
    case .settings: return
    }
    panel = chooser
    chooser.beginSheetModal(for: window) { [weak self, weak chooser] response in
      guard let self, let chooser, self.panel === chooser else { return }
      self.panel = nil
      if response == .OK { self.submit(.init(action, chooser.urls, suffix: suffix)) }
    }
  }

  func submit(_ request: FinderRequest) {
    guard request.valid() else {
      fail(FinderIssue(request.action == .image ? "请选择 1 至 100 张 PNG 或 JPEG 图片" : "请选择有效的本机项目，一次最多 1024 项"))
      return
    }
    if request.action == .settings { openSettings?(); return }
    if active {
      guard [.archive, .extract, .image].contains(request.action) else {
        fail(FinderIssue("请等当前文件操作完成，再执行此操作"))
        return
      }
      guard queue.count < 20 else { fail(FinderIssue("待处理操作过多，请稍后重试")); return }
      queue.append(request)
      return
    }
    let urls = request.urls
    do {
      switch request.action {
      case .settings: return
      case .archive, .extract, .image:
        let title = request.action == .image ? "正在压缩图片" : request.action == .archive ? "正在压缩 ZIP" : "正在解压 ZIP"
        let current = scope
        begin(title, cancellable: true)
        worker.run(request, progress: { [weak self] done, total in
          guard self?.scope == current else { return }
          self?.progress = total > 0 ? 100 * Double(done) / Double(total) : nil
        }, completion: { [weak self] result in
          guard let self else { return }
          guard self.scope == current else { self.end(); return }
          switch result {
          case .success(let output) where request.action == .image: self.imagesCompleted(output)
          case .success(let output): self.completed(request.action == .archive ? "压缩完成" : "解压完成", output.urls)
          case .failure(let error): self.fail(error)
          }
          self.end()
        })
      case .cut:
        try clipboard.cut(urls)
        notice.present(symbol: "scissors", heading: "已剪切 \(urls.count) 项", detail: "在目标文件夹右键选择「粘贴到这里」",
          action: "取消剪切", perform: { [weak self] in self?.clipboard.reset() }, dismiss: "知道了", ignore: {})
      case .paste:
        transfer(try clipboard.current(), to: urls[0])
      case .create:
        guard let suffix = request.suffix, formats.contains(suffix) else { throw FinderIssue("此后缀已移除，请重新打开右键菜单") }
        let file = try FinderFiles.create(in: urls[0], suffix: suffix)
        NSWorkspace.shared.activateFileViewerSelecting([file])
      }
    } catch { fail(error) }
  }

  private func transfer(_ plan: FinderFiles.Transfer, to folder: URL, copyOnly: Bool = false) {
    let moving = plan.move && !copyOnly
    let current = scope
    begin(moving ? "正在移动文件" : "正在复制文件", cancellable: false)
    let task = Task.detached(priority: .userInitiated) {
      Result { try plan.perform(to: folder, copyOnly: copyOnly) }
    }
    transferTask = task
    Task { [weak self] in
      let result = await task.value
      guard let self else { return }
      self.transferTask = nil
      guard self.scope == current else { self.end(); return }
      switch result {
      case .success(let files):
        self.clipboard.finish(plan)
        self.completed(moving ? "移动完成" : "复制完成", files)
      case .failure(is FinderFiles.CrossVolume):
        self.notice.present(symbol: "externaldrive", heading: "目标在另一个磁盘", detail: "可选择仅复制，原文件会保留在原处。",
          action: "仅复制", perform: { [weak self] in
            guard let self, !self.active, let fresh = try? self.clipboard.current(),
              fresh.move, fresh.boardChange == plan.boardChange else { return }
            self.transfer(plan, to: folder, copyOnly: true)
          }, dismiss: "取消", ignore: {})
      case .failure(let issue as FinderFiles.Partial):
        self.clipboard.finish(plan)
        let heading = "仅完成 \(issue.completed.count) / \(issue.total) 项，其余原件已保留"
        if issue.denied {
          self.accessNotice(heading, "访问受限，已停止处理。请检查源文件和目标文件夹。", completed: issue.completed)
        } else { self.completed(heading, issue.completed) }
      case .failure(let error): self.fail(error)
      }
      self.end()
    }
  }

  private func begin(_ title: String, cancellable: Bool) {
    notice.close()
    working = title
    progress = nil
    cancelling = false
    let panel = FinderProgressPanel()
    progressPanel = panel
    // Small files should complete without flashing a progress window.
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { [weak self, weak panel] in
      guard let self, let panel, self.progressPanel === panel else { return }
      panel.present(model: self, cancellable: cancellable)
    }
  }

  func cancel() {
    cancelling = true
    transferTask?.cancel()
    worker.cancel()
  }

  private func end() {
    progressPanel?.close()
    progressPanel = nil
    working = ""
    while !active && !queue.isEmpty { submit(queue.removeFirst()) }
  }

  private func imagesCompleted(_ output: FinderWorker.Output) {
    let count = output.paths.count
    let heading = output.cancelled ? "已停止压缩，完成 " + String(count) + " 张"
      : count == 0 ? "已保留原图" : "已压缩 " + String(count) + " 张，节省 " + MacUnits.size(output.saved)
    if output.accessDenied > 0 {
      accessNotice(heading, "跳过 \(output.skipped) 张，其中 \(output.accessDenied) 张访问受限。原图已保留。", completed: output.urls)
      return
    }
    let detail = output.skipped > 0 ? "跳过 " + String(output.skipped) + " 张无法处理的图片，原图已保留"
      : count == 0 ? "继续压缩会影响画质或不能明显减小体积"
      : output.unchanged > 0 ? "另有 " + String(output.unchanged) + " 张无需压缩，已保留原图" : "副本已存至原图旁，原图未更改"
    notice.present(symbol: "photo", heading: heading, detail: detail,
      action: count == 0 ? "访达设置" : "在访达中显示", perform: { [weak self] in
        if count == 0 { self?.openSettings?() }
        else { NSWorkspace.shared.activateFileViewerSelecting(output.urls) }
      }, dismiss: "完成", ignore: {})
  }

  private func completed(_ heading: String, _ urls: [URL]) {
    let detail = urls.count == 1 ? urls[0].lastPathComponent : "共 \(urls.count) 项"
    notice.present(symbol: "checkmark.circle", heading: heading, detail: detail, action: "在访达中显示",
      perform: { NSWorkspace.shared.activateFileViewerSelecting(urls) }, dismiss: "完成", ignore: {})
  }

  private func accessNotice(_ heading: String, _ detail: String, completed: [URL] = []) {
    notice.present(symbol: "lock", heading: heading, detail: detail,
      action: "系统权限", perform: { [weak self] in self?.openPermissions?() },
      dismiss: completed.isEmpty ? "关闭" : "在访达中显示", ignore: {
        if !completed.isEmpty { NSWorkspace.shared.activateFileViewerSelecting(completed) }
      })
  }

  private func fail(_ error: Error) {
    if error is CancellationError { return }
    if FinderIssue.accessDenied(error) {
      accessNotice("文件访问受限", (error as? FinderIssue)?.message ?? "请检查原文件和目标文件夹的读写权限")
      return
    }
    notice.present(symbol: "exclamationmark.triangle", heading: "未能完成访达操作",
      detail: (error as? FinderIssue)?.message ?? "请检查文件是否可用以及读写权限",
      action: "访达设置", perform: { [weak self] in self?.openSettings?() }, dismiss: "关闭", ignore: {})
  }
}
