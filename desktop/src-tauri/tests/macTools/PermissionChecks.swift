import AppKit
import SwiftUI

extension MacToolChecks {
  @MainActor static func permissions() async throws {
    checkSettingsNavigation()
    checkSettingsTransition()
    checkSettingsGeometry()
    checkPermissionStatus()
    let home = try fixture()
    let fm = FileManager.default
    defer { try? fm.removeItem(at: home) }
    if CommandLine.arguments.contains("--windows") { try await checkPermissionReturn(home: home) }
    let trash = home.appendingPathComponent(".Trash", isDirectory: true)
    precondition(MacDiskAccess.probe(home: home) == .unknown)
    try write("sample", trash.appendingPathComponent("file"))
    precondition(MacDiskAccess.probe(home: home) == .available)
    let folder = home.appendingPathComponent("denied", isDirectory: true)
    let file = folder.appendingPathComponent("test.txt")
    try write("sample", file)
    try write("sample", home.appendingPathComponent("visible.txt"))
    try fm.createSymbolicLink(at: home.appendingPathComponent("link"), withDestinationURL: folder)
    let denial = NSError(domain: NSPOSIXErrorDomain, code: Int(EPERM))
    let wrapped = NSError(domain: NSCocoaErrorDomain, code: NSFileReadUnknownError, userInfo: [NSUnderlyingErrorKey: denial])
    let root = FileManager.default.homeDirectoryForCurrentUser
    let acl = NSError(domain: NSPOSIXErrorDomain, code: Int(EACCES))
    let noRead = NSError(domain: NSCocoaErrorDomain, code: NSFileReadNoPermissionError, userInfo: [NSUnderlyingErrorKey: acl])
    var local = MacScanProgress()
    local.skip(noRead, at: root.appendingPathComponent("Library/Other"), otherwise: "unexpected")
    local.skip(acl, at: root.appendingPathComponent("Downloads/locked"), otherwise: "unexpected")
    precondition(local.access.count == 2 && local.access.panes.isEmpty)
    precondition(!local.reasons.joined().contains("完全磁盘访问权限"))
    precondition(MacFileAccessIssues.denial(wrapped) == .policy)
    var progress = MacScanProgress()
    progress.skip(wrapped, at: root.appendingPathComponent("Library/Mail"), otherwise: "unclassified")
    for n in 0..<8 {
      progress.skip(NSError(domain: NSCocoaErrorDomain, code: NSFileWriteNoPermissionError),
        at: root.appendingPathComponent("Downloads/fixture-\(n)"), otherwise: "unclassified")
    }
    progress.skip(NSError(domain: NSPOSIXErrorDomain, code: Int(ENOENT)), at: file, otherwise: "已移走")
    precondition(progress.skipped == 10 && progress.access.count == 9 && progress.access.examples.count == 5)
    precondition(progress.access.panes == [.disk, .files] && progress.issues == ["已移走"])
    precondition(progress.summary == "9 项访问受限 · 跳过 1 项")
    precondition(!progress.reasons.contains("9 项访问受限。") && progress.access.details.first == "9 项访问受限。")
    for component in ["Downloads", "Documents", "Desktop"] {
      precondition(MacFileAccessIssues.target(home.appendingPathComponent(component), home: home) == .files)
    }
    precondition(MacFileAccessIssues.target(trash, home: home) == .disk)
    precondition(MacFileAccessIssues.target(URL(fileURLWithPath: "/Volumes/USB/Docs")) == .files)
    precondition(MacFileAccessIssues.target(URL(fileURLWithPath: "/System/Library")) == nil)
    precondition(MacFileAccessIssues.target(URL(fileURLWithPath: home.path + "-other/Library"), home: home) == nil)
    precondition(MacFileAccessIssues.target(file, home: home) == nil)
    if #available(macOS 13, *) {
      let app = URL(fileURLWithPath: "/Applications/Synthetic.app")
      precondition(MacFileAccessIssues.target(app) == nil && MacFileAccessIssues.target(app, modifyingApp: true) == .appManagement)
    }

    if getuid() != 0 {
      for item in [trash, folder] { precondition(chmod(item.path, 0) == 0) }
      defer { for item in [trash, folder] { chmod(item.path, 0o700) } }
      precondition(MacDiskAccess.probe(home: home) == .restricted)
      for tool in [MacTool.space, .large, .photos, .duplicates] {
        let blocked = try MacStorageScan.scan(tool, roots: [folder], job: MacScanJob())
        precondition(blocked.items.isEmpty && blocked.progress.access.count == 1 && blocked.progress.incomplete)
      }
      let part = try MacStorageScan.scan(.space, roots: [home], job: MacScanJob())
      precondition(part.progress.access.count >= 2 && part.progress.skipped > part.progress.access.count)
      precondition(part.disk.map(\.url.lastPathComponent) == ["visible.txt"])
      let readOnly = try MacCleanupRules(home: home, running: []).scan([.trash], job: MacScanJob())
      precondition(readOnly.managed.isEmpty && readOnly.progress.access.count == 1)
      do {
        _ = try FinderFiles.create(in: folder, suffix: "txt")
        preconditionFailure("Created a file in an inaccessible folder")
      } catch {
        precondition((error as? FinderIssue)?.denied == true || MacFileAccessIssues.denied(error))
      }
    }
    let full = try MacStorageScan.scan(.space, roots: [home], job: MacScanJob())
    precondition(full.progress.access.count == 0 && full.progress.skipped == 1)
    precondition(Set(full.disk.map(\.url.lastPathComponent)) == [".Trash", "denied", "visible.txt"])
    if getuid() != 0 {
      let apps = home.appendingPathComponent("Applications")
      let testApp = try mockApp(apps, id: "com.example.unreadable")
      let plist = testApp.appendingPathComponent("Contents/Info.plist")
      let appJob = MacScanJob()
      precondition(chmod(plist.path, 0) == 0)
      defer { chmod(plist.path, 0o600) }
      let listing = try MacUninstallRules(home: home, roots: [apps]).list(job: appJob)
      precondition(listing.isEmpty && appJob.progress.access.count == 1)
    }
    let review = MacReviewSession()
    review.start(.files(.duplicates, [home]))
    try await until("Duplicate scan did not finish") { review.progress == nil }
    precondition(review.report?.items.count == 2)
    review.chooseSuggested(true)
    let selected = review.selection
    let callback = review.permissionReturn()
    callback()
    precondition(review.returnedFromSettings && review.selection == selected && selected.count == 1)
    review.rescan()
    guard case .rescan = review.sheet else { preconditionFailure("Selection was not protected") }
    precondition(review.selection == selected)
    review.rescan(discardSelection: true)
    try await until("Second scan did not finish") { review.progress == nil }
    callback()
    precondition(!review.returnedFromSettings && review.selection.isEmpty && review.report?.items.count == 2)
    let after = review.permissionReturn()
    let outcome = MacTrash.commit(review.report!, selected: selected, job: MacScanJob(), running: { [] }, move: { _ in throw denial })
    precondition(outcome.moved.isEmpty && outcome.access.count == 1 && outcome.failures.count == 1)
    precondition(fm.fileExists(atPath: file.path))
    review.configure(nil)
    after()
    precondition(!review.returnedFromSettings && review.request == nil && review.sheet == nil)
    print("Permissions · denied and partial scans, no false grants, bounded paths, scoped rescan, selection and cancellation passed")
  }

  private static func checkSettingsNavigation() {
    for major in [12, 13, 15, 26, 27] {
      for pane in MacSettings.Pane.allCases {
        let urls = pane.urls(major: major, bundle: "cn.tboxos.desktop")
        precondition(!urls.isEmpty && urls.allSatisfy { $0.scheme == "x-apple.systempreferences" })
        if pane.rawValue.hasPrefix("Privacy_") {
          precondition(urls.first?.query == pane.rawValue)
          precondition(urls.contains { $0.absoluteString.hasSuffix("security?" + pane.rawValue) })
        }
        if pane == .notifications { precondition(urls.first?.query == "id=cn.tboxos.desktop") }
        if pane == .keyboard {
          precondition(urls.first?.query == "Shortcuts")
          precondition(pane.location(major: major).hasSuffix("→ 输入法"))
          precondition(pane.instructions(app: "方舟", reviewing: false, major: major).contains("⌃空格"))
        }
        precondition(!pane.location(major: major).isEmpty)
      }
    }
    let prior = OperatingSystemVersion(majorVersion: 27, minorVersion: 2, patchVersion: 9)
    let current = OperatingSystemVersion(majorVersion: 27, minorVersion: 3, patchVersion: 0)
    let future = OperatingSystemVersion(majorVersion: 28, minorVersion: 0, patchVersion: 0)
    for pane in MacSettings.Pane.allCases {
      let canAdd = [MacSettings.Pane.files, .screen, .disk, .appManagement].contains(pane)
      for version in [current, future] {
        precondition(pane.addition(on: version) == (canAdd ? .picker : .none))
        precondition(!pane.instructions(app: "Fixture", reviewing: false, major: version.majorVersion).contains("拖入"))
      }
    }
    precondition(MacSettings.Pane.disk.addition(on: prior) == .pickerAndDrag)
    precondition(MacSettings.Pane.files.addition(on: .init(majorVersion: 26, minorVersion: 6, patchVersion: 0)) == .none)
    precondition(MacGuideFeedback.drop([]) == .rejected && MacGuideFeedback.drop(.copy) == .dropped)
    precondition(MacGuideFeedback.rejected.hint(draggable: false).contains("＋"))
    precondition(!MacGuideFeedback.dropped.hint(draggable: false).contains("已允许"))
    precondition(MacSettings.Pane.finder.location(major: 27) == "通用 → 登录项 → 文件提供程序")
    precondition(MacSettings.Pane.finder.location(major: 14).hasSuffix("扩展 → 访达"))
    precondition(MacSettings.Pane.screen.displayTitle(major: 12) == "屏幕录制")
    precondition(MacSettings.Pane.screen.displayTitle(major: 27) == "录屏与系统录音")
    precondition(MacSettings.Pane.disk.directions(major: 27)?.contains("完全磁盘访问权限") == true)
    precondition(MacSettings.Pane.screen.instructions(app: "Fixture", reviewing: true).contains("Fixture") == false)
  }

  @MainActor private static func checkPermissionStatus() {
    for state in [MacPermissionStatus.allowed, .enabled, .active("部分照片"), .active("静默送达"), MacDiskAccess.available.status] {
      precondition(state.active && state.button == "管理")
    }
    precondition(!MacDiskAccess.available.status.label.contains("已允许"))
    precondition(MacDiskAccess.restricted.status.button == "检查" && !MacDiskAccess.restricted.status.active)
    precondition(MacDiskAccess.unknown.status.button == "查看" && !MacDiskAccess.unknown.status.active)
    precondition(MacPermissionStatus.notRequested.button == "查看")
    precondition(MacPermissionStatus.disabled("未允许").button == "去开启")
    var snapshot = MacPermissionSnapshot()
    precondition(snapshot[.appManagement].button == "查看")
    snapshot.states[.screen] = .active("可录屏")
    precondition(snapshot[.screen].active)
    snapshot.states[.screen] = .check("当前不可录屏")
    precondition(!snapshot[.screen].active && snapshot[.screen].button == "检查")
    let board = NSPasteboard.withUniqueName()
    defer { board.releaseGlobally() }
    board.setString("unchanged", forType: .string)
    precondition(MacGuideFeedback.copyPath(URL(fileURLWithPath: "/tmp/Other.app"), to: board) == .failed)
    precondition(board.string(forType: .string) == "unchanged")
    if Bundle.main.bundleURL.pathExtension == "app" {
      precondition(MacGuideFeedback.copyPath(Bundle.main.bundleURL, to: board) == .copied)
      precondition(board.string(forType: .string) == Bundle.main.bundleURL.path)
      precondition(board.types?.contains(.init("org.nspasteboard.TransientType")) == true)
    }
  }

  // Simulate a slow OS callback arriving after the next foreground read.
  // Only the test process receives the events. No system permission is requested.
  @MainActor private final class PermissionReads {
    var reads = 0
    var delayed: CheckedContinuation<Void, Never>?
    var discarded = false

    func read() async -> MacPermissionSnapshot {
      reads += 1
      let id = reads
      if id == 1 {
        await withCheckedContinuation { delayed = $0 }
        discarded = Task.isCancelled
      }
      let disk: MacDiskAccess = id == 2 ? .available : .restricted
      return MacPermissionSnapshot(states: [.disk: disk.status,
        .microphone: id == 2 ? .allowed : .disabled("未允许")])
    }
  }

  @MainActor private static func checkPermissionReturn(home: URL) async throws {
    let board = NSPasteboard.withUniqueName()
    defer { board.releaseGlobally() }
    let probe = PermissionReads()
    let permissions = MacPermissionsView(finder: FinderController(mailbox: nil, board: board),
      trash: MacTrashWatch(home: home), inspect: { await probe.read() })
    let rect = NSRect(x: 0, y: 0, width: 635, height: 837)
    let panel = NSPanel(contentRect: rect, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    let view = NSHostingView(rootView: permissions.frame(width: rect.width, height: rect.height)
      .background(Color(nsColor: .windowBackgroundColor)).environment(\.colorScheme, .light))
    panel.appearance = NSAppearance(named: .aqua)
    panel.isReleasedWhenClosed = false
    panel.ignoresMouseEvents = true
    panel.alphaValue = 0
    panel.contentView = view
    panel.orderFrontRegardless()
    defer { panel.close() }
    try await until("Initial permission check missing") { probe.delayed != nil }
    for _ in 0..<3 {
      NotificationCenter.default.post(name: NSApplication.didBecomeActiveNotification, object: NSApp)
      try await Task.sleep(nanoseconds: 30_000_000)
    }
    try await until("No foreground recheck") { probe.reads >= 2 }
    probe.delayed?.resume()
    probe.delayed = nil
    try await until("Superseded permission check was not cancelled") { probe.discarded }
    try await Task.sleep(nanoseconds: 150_000_000)
    precondition(probe.reads == 2, "Foreground notifications should coalesce")
    let previews = ProcessInfo.processInfo.environment["ARK_MAC_TOOLS_PREVIEWS"].map { URL(fileURLWithPath: $0, isDirectory: true) }
    if let previews { try capture(view, directory: previews, file: "permissions-return") }
    NotificationCenter.default.post(name: NSApplication.didBecomeActiveNotification, object: NSApp)
    try await until("Permission revocation was not rechecked") { probe.reads == 3 }
    if let previews {
      try await Task.sleep(nanoseconds: 150_000_000)
      try capture(view, directory: previews, file: "permissions-revoked")
    }
    print("Permissions · foreground updates coalesced, stale read cancelled, simulated revocation rechecked")
  }

  private static func checkSettingsTransition() {
    var visit = MacSettingsTransition()
    precondition(visit.next(front: .ark, visible: false, elapsed: 0) == .wait)
    precondition(visit.next(front: .settings, visible: true, elapsed: 1) == .guide)
    var switchBack = visit, movedAway = visit, hidden = visit, closing = visit
    precondition(visit.next(front: .settings, visible: false, elapsed: 2) == .wait)
    precondition(visit.next(front: .settings, visible: true, elapsed: 2.1) == .guide)
    precondition(visit.next(front: .other, visible: false, elapsed: 3) == .wait)
    precondition(visit.next(front: .other, visible: false, elapsed: 3.4) == .restore)
    precondition(switchBack.next(front: .ark, visible: true, elapsed: 2) == .restore)
    precondition(movedAway.next(front: .other, visible: true, elapsed: 2) == .hide)
    precondition(movedAway.next(front: .other, visible: true, elapsed: 3.4) == .pause)
    precondition(movedAway.next(front: .other, visible: false, elapsed: 5) == .wait)
    precondition(movedAway.next(front: .other, visible: false, elapsed: 5.4) == .discard)
    precondition(closing.next(front: .other, visible: true, elapsed: 2) == .hide)
    precondition(closing.next(front: .other, visible: true, elapsed: 2.35) == .hide)
    precondition(closing.next(front: .other, visible: false, elapsed: 2.8) == .wait)
    precondition(closing.next(front: .other, visible: false, elapsed: 3.3) == .restore)
    precondition(hidden.next(front: .other, visible: true, elapsed: 3) == .hide)
    precondition(hidden.next(front: .other, visible: true, elapsed: 94) == .discard)
    var failed = MacSettingsTransition()
    precondition(failed.next(front: .other, visible: false, elapsed: 8) == .discard)
  }

  @MainActor private static func checkSettingsGeometry() {
    func row(_ pid: Int32, _ bounds: CGRect, layer: Int = 0) -> [String: Any] {
      [kCGWindowOwnerPID as String: pid, kCGWindowLayer as String: layer, kCGWindowBounds as String: bounds.dictionaryRepresentation]
    }
    let full = CGRect(x: 0, y: 26, width: 1440, height: 852)
    let target = CGRect(x: 150, y: 100, width: 735, height: 615)
    let rows = [row(7, full), row(3, full, layer: 4), row(3, target), row(3, CGRect(x: 40, y: 5, width: 200, height: 100))]
    let frame = MacSettingsVisit.settingsFrame(rows, pid: 3, top: 900)
    precondition(frame == CGRect(x: 150, y: 185, width: 735, height: 615))
    let size = CGSize(width: 284, height: 310)
    let right = MacSettingsVisit.position(size, beside: frame, in: full)
    precondition(full.contains(right) && right.minX > target.maxX)
    let narrow = CGRect(x: -775, y: -230, width: 760, height: 510)
    let left = MacSettingsVisit.position(size, beside: narrow, in: narrow)
    precondition(narrow.contains(left) && left.maxX < narrow.midX)
    precondition(narrow.contains(MacSettingsVisit.position(size, beside: nil, in: narrow)))
  }
}
