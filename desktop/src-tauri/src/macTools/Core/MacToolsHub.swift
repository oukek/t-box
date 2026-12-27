import AppKit
import SwiftUI

/// The system tools share one window and one sampler with the menu and the
/// launcher. All long-running work belongs either to a page or to this account.
@available(macOS 12, *)
@MainActor
final class MacToolsHub: NSObject, ObservableObject, NSWindowDelegate {
  let performance: MacPerformance
  let review = MacReviewSession()
  let photos = MacPhotoSession()
  let protection = MacProtection()
  let trash = MacTrashWatch()
  let finder: FinderController
  private var pendingFinderPage: MacTool?
  private let notification = MacReminderPanel()
  @Published private(set) var page = MacTool.monitor
  @Published var library = false
  @Published var reminders = false
  @Published var permissionSheet = false
  @Published var islandSupported = false
  @Published var notice = ""
  // NSWindow can retain its hosting view after close. The window lifecycle,
  // not a SwiftUI disappearance callback, owns this subscription.
  private let readings = UUID()
  private var scope = UUID()
  private(set) var window: NSWindow?
  private weak var returnWindow: NSWindow?
  private var picker: NSOpenPanel?
  private var preferences: MacPreferences?

  init(performance: MacPerformance? = nil, finder: FinderController? = nil) {
    self.performance = performance ?? MacPerformance()
    self.finder = finder ?? FinderController()
    super.init()
    self.finder.openSettings = { [weak self] in self?.openFromFinder(.finder) }
    self.finder.openPermissions = { [weak self] in self?.openFromFinder(.permissions) }
    review.pick = { [weak self] in self?.pickFolders(compare: $0) }
    review.changed = { [weak self] in self?.performance.sample(force: true) }
    protection.alert = { [weak self] event in
      guard let self else { return }
      self.notification.present(symbol: event.kind.symbol, heading: event.title, detail: event.name,
        action: "查看记录", perform: { [weak self] in self?.show(.protection) },
        dismiss: "忽略本次", ignore: { [weak self] in self?.protection.mark(event.id, "已忽略") })
    }
    trash.alert = { [weak self] change in
      guard let self else { return }
      let hasApps = !change.apps.isEmpty
      self.notification.present(symbol: "trash", heading: hasApps ? "应用已移到废纸篓" : "废纸篓提醒",
        detail: hasApps ? "可检查关联的缓存和个人资料" :
          (self.trash.limit.bytes == nil ? "有新项目移入，可前往访达检查。" : "本机废纸篓占用已达 " + self.trash.limit.title),
        action: hasApps ? "查看残留" : "在访达查看", perform: { [weak self] in
          guard let self else { return }
          if hasApps { self.openResiduals() } else { self.showTrash() }
        }, dismiss: "静音 1 小时", ignore: { [weak self] in self?.trash.snooze() })
    }
    NotificationCenter.default.addObserver(self, selector: #selector(terminating(_:)), name: NSApplication.willTerminateNotification, object: nil)
    let workspace = NSWorkspace.shared.notificationCenter
    for name in [NSWorkspace.sessionDidResignActiveNotification, NSWorkspace.willSleepNotification] {
      workspace.addObserver(self, selector: #selector(pauseNotices(_:)), name: name, object: nil)
    }
    for name in [NSWorkspace.sessionDidBecomeActiveNotification, NSWorkspace.didWakeNotification] {
      workspace.addObserver(self, selector: #selector(resumeNotices(_:)), name: name, object: nil)
    }
  }

  private func openFromFinder(_ page: MacTool) {
    if preferences == nil { pendingFinderPage = page }
    else { show(page) }
  }

  func select(owner: String) {
    let next = MacPreferences(owner: owner)
    if preferences?.key == next.key { return }
    if preferences != nil { reset() }
    preferences = next
    review.configure(next)
    protection.configure(next)
    trash.configure(next)
    if let pendingFinderPage {
      self.pendingFinderPage = nil
      show(pendingFinderPage)
    }
  }

  @objc nonisolated private func pauseNotices(_ note: Notification) {
    if Thread.isMainThread { MainActor.assumeIsolated { pause() } }
    else { DispatchQueue.main.async { [weak self] in self?.pause() } }
  }

  private func pause() {
    notification.close()
    protection.stop()
    trash.stop()
  }

  @objc nonisolated private func resumeNotices(_ note: Notification) {
    if Thread.isMainThread { MainActor.assumeIsolated { resume() } }
    else { DispatchQueue.main.async { [weak self] in self?.resume() } }
  }

  private func resume() {
    guard preferences != nil else { return }
    protection.recheck()
    trash.recheck()
  }

  @objc private func terminating(_ notification: Notification) { reset() }

  func reset() {
    MacSettings.cancel()
    returnWindow = nil
    scope = UUID()
    if preferences != nil { finder.reset() }
    preferences = nil
    notification.close()
    trash.configure(nil)
    protection.configure(nil)
    performance.reset()
    dismissPage()
    review.configure(nil)
    if let window {
      if let sheet = window.attachedSheet { window.endSheet(sheet, returnCode: .cancel) }
      window.close()
    }
    window = nil
    page = .monitor
  }

  private func dismissPage() {
    picker?.cancel(nil)
    picker = nil
    reminders = false
    permissionSheet = false
    review.reset()
    photos.clear()
    library = false
    notice = ""
  }

  @discardableResult
  func navigate(_ next: MacTool) -> Bool {
    guard preferences != nil else { return false }
    guard next != page else { return true }
    guard window?.attachedSheet == nil, !review.working, !photos.removing else {
      notice = "请先完成或停止当前操作"
      return false
    }
    // A shortcut or the sidebar can open permissions mid-scan. Keep the
    // current scope, selections and photo session alive underneath the sheet.
    if next == .permissions, window?.isVisible == true,
      review.request != nil || library || page == .applications {
      permissionSheet = true
      return true
    }
    dismissPage()
    page = next
    if window?.isVisible == true && window?.isMiniaturized == false { observe() }
    return true
  }

  func show(_ tool: MacTool, returningTo source: NSWindow? = nil) {
    guard preferences != nil else { return }
    returnWindow = source
    navigate(tool)
    let target = window ?? createWindow()
    NSApp.unhide(nil)
    if target.isMiniaturized { target.deminiaturize(nil) }
    target.makeKeyAndOrderFront(nil)
    observe()
    NSApp.activate(ignoringOtherApps: true)
  }

  /// Keep a pending review intact. The scan never selects or removes files.
  func scanCleanupIfIdle() {
    guard preferences != nil, page == .clean, window?.isVisible == true, window?.attachedSheet == nil,
      !permissionSheet, review.sheet == nil, !review.working, review.request == nil, !review.areas.isEmpty else { return }
    review.start(.cleanup(review.areas))
  }

  private func createWindow() -> NSWindow {
    let bounds = NSScreen.main?.visibleFrame.size ?? CGSize(width: 1024, height: 768)
    let size = CGSize(width: min(934, bounds.width), height: min(692, bounds.height))
    let target = NSWindow(contentRect: NSRect(origin: .zero, size: size),
      styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
    target.title = "方舟 · Mac 工具"
    target.minSize = NSSize(width: min(745, size.width), height: min(510, size.height))
    target.isReleasedWhenClosed = false
    target.delegate = self
    let view = NSHostingView(rootView: MacToolsRoot(hub: self))
    view.frame = target.contentView!.bounds
    target.contentView?.addSubview(view)
    WindowChrome.install(on: target, content: view, icon: NSImage(systemSymbolName: "macbook", accessibilityDescription: nil))
    target.center()
    window = target
    return target
  }

  private func observe() {
    performance.listen(readings, MacPerformance.Demand.forTool(page))
  }

  func windowWillMiniaturize(_ note: Notification) {
    performance.listen(readings, nil)
  }

  func windowDidDeminiaturize(_ note: Notification) {
    observe()
  }

  func windowWillClose(_ note: Notification) {
    guard let target = note.object as? NSWindow, target === window else { return }
    let source = returnWindow
    returnWindow = nil
    performance.listen(readings, nil)
    dismissPage()
    target.contentView = nil
    window = nil
    // Only a visit from the host settings owns a return destination. Never
    // reopen a hidden host after a launcher, menu-bar or Finder action.
    if NSApp.isActive, let source, source.isVisible, source.isOnActiveSpace, !source.isMiniaturized,
      NSApp.keyWindow == nil || NSApp.keyWindow === target || NSApp.keyWindow?.sheetParent === target {
      source.makeKeyAndOrderFront(nil)
      source.attachedSheet?.makeKeyAndOrderFront(nil)
    }
  }

  private func pickFolders(compare: Bool) {
    guard let window, window.attachedSheet == nil, picker == nil, !review.working,
          [.space, .large, .duplicates, .photos].contains(page) else { return }
    let (ticket, tool) = (scope, page)
    let panel = NSOpenPanel()
    panel.canChooseDirectories = true
    panel.canChooseFiles = false
    panel.canCreateDirectories = false
    panel.allowsMultipleSelection = tool != .space
    panel.resolvesAliases = false
    panel.prompt = "开始扫描"
    panel.message = compare ? "选择至少两个独立文件夹，比较相对路径、空目录和文件内容" : tool == .space ? "选择一个文件夹或磁盘查看占用" : "选择要检查的文件夹，可多选"
    picker = panel
    panel.beginSheetModal(for: window) { [weak self, weak window, weak panel] result in
      guard let self, let panel, self.picker === panel else { return }
      self.picker = nil
      guard self.scope == ticket, self.window === window, self.page == tool, result == .OK, !panel.urls.isEmpty else { return }
      self.review.start(compare && tool == .duplicates ? .folders(panel.urls) : .files(tool, panel.urls))
    }
  }

  func openResiduals() {
    show(.applications)
    guard page == .applications, !review.working, !trash.pending.isEmpty, window?.attachedSheet == nil else { return }
    guard review.request == nil else {
      notice = "请先返回应用列表，再查看新的卸载残留"
      return
    }
    let apps = trash.pending
    trash.dismissPending()
    review.start(.applications(apps, residual: true))
  }

  func showTrash() {
    if !NSWorkspace.shared.open(URL(fileURLWithPath: NSHomeDirectory() + "/.Trash")) {
      show(.clean)
      notice = "请在访达中打开废纸篓"
    }
  }
}

