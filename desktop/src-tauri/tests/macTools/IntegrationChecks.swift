import SwiftUI
import AppKit

extension MacToolChecks {
  /// Drive the real AppKit field and return-key path in a disposable process.
  /// The native tool provider must not dispatch private state through the SDK.
  @MainActor static func integration() async throws {
    let home = try fixture()
    let owner = "mac-synthetic-" + UUID().uuidString
    let defaults = UserDefaults(suiteName: owner)!
    defer {
      defaults.removePersistentDomain(forName: owner)
      try? FileManager.default.removeItem(at: home)
    }
    let library = PluginLibrary(base: home, defaults: defaults)
    library.select(owner: owner)
    let host = MacToolsHub(performance: MacPerformance(sampler: DemoSampler()))
    host.select(owner: owner)
    let controller = LauncherController(worker: nil, library: library)
    controller.results.performance = host.performance
    defer { controller.reset(); host.reset() }
    let tools = MacTool.allCases.map {
      QuickRow(id: $0.id, title: $0.info.title, detail: "", shortcut: "", pinned: $0 == .monitor,
        icon: nil, iconVariant: nil, input: nil)
    }
    let competition = QuickRow(id: "app:unrelated", title: "内存", detail: "", shortcut: "", pinned: true,
      icon: nil, iconVariant: nil, input: nil, previewId: "other")
    controller.update(tools + [competition])
    var forwarded = 0
    controller.inputs.call = { _, _, _, reply in forwarded += 1; reply(nil) }
    controller.toggle()
    guard let panel = NSApp.windows.first(where: { $0.isVisible && $0.title == "方舟快速启动" }),
      let editor = panel.firstResponder as? NSTextView, let field = editor.delegate as? NSTextField else {
      preconditionFailure("Missing AppKit launcher")
    }
    func enter(_ value: String) {
      editor.setSelectedRange(.init(location: 0, length: editor.string.utf16.count))
      editor.insertText(value, replacementRange: .init(location: NSNotFound, length: 0))
    }
    enter("内存")
    precondition(controller.results.nativePreview == .monitor && controller.results.selected == MacTool.monitor.id)
    precondition(forwarded == 0 && controller.results.previewing)
    controller.update(tools + [competition])
    precondition(controller.results.nativePreview == .monitor && forwarded == 0)
    enter("完全磁盘访问权限")
    precondition(controller.results.selected == MacTool.permissions.id && forwarded == 0)
    enter("智能清理")
    precondition(controller.results.nativePreview == nil && controller.results.selected == MacTool.clean.id)
    enter("释放内存")
    precondition(controller.results.nativePreview == .monitor && forwarded == 0)
    var launched = false
    controller.choose = { id in
      precondition(id == MacTool.monitor.id && !panel.isVisible)
      launched = true
      host.show(.monitor)
    }
    precondition(controller.control(field, textView: editor, doCommandBy: #selector(NSResponder.insertNewline(_:))))
    precondition(launched && host.window?.isVisible == true && host.page == .monitor)
    try await until("Native window did not attach to the shared sampler") { host.performance.snapshot.processesRead }
    guard let window = host.window else { fatalError("Missing Mac tools window") }
    precondition(window.titleVisibility == .hidden && window.standardWindowButton(.closeButton)?.isHidden == true)
    precondition(window.contentView?.subviews.contains(where: { $0 is WindowChrome }) == true)
    let status = UUID()
    host.performance.listen(status, .init(gauges: [.network]))
    window.miniaturize(nil)
    try await until("Minimizing did not release process sampling") { window.isMiniaturized && !host.performance.needsProcesses }
    precondition(host.performance.active)
    window.deminiaturize(nil)
    try await until("Restoring did not resume process sampling") { !window.isMiniaturized && host.performance.needsProcesses }
    host.performance.listen(status, nil)
    host.show(.space)
    try await until("Disk page did not subscribe to capacity changes") {
      !host.performance.needsProcesses && host.performance.snapshot.disk != nil
    }
    window.miniaturize(nil)
    try await until("Minimized disk page kept sampling") { window.isMiniaturized && !host.performance.active }
    window.deminiaturize(nil)
    try await until("Restored disk page lost its subscription") {
      !window.isMiniaturized && host.performance.snapshot.disk != nil
    }
    host.show(.clean)
    try await until("Leaving monitor did not release the process subscription") { !host.performance.needsProcesses }
    precondition(host.window === window && host.page == .clean)
    let sheet = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 390, height: 160), styleMask: [.titled], backing: .buffered, defer: false)
    sheet.isReleasedWhenClosed = false
    window.beginSheet(sheet, completionHandler: nil)
    var callbacks = 0
    let visit = MacSettingsVisit(pane: .disk, source: sheet, onReturn: { callbacks += 1 })
    window.orderBack(nil)
    visit.finish(restore: true)
    visit.finish(restore: true)
    try await until("Original sheet was lost on return") {
      window.isVisible && window.attachedSheet === sheet && sheet.isKeyWindow
    }
    precondition(callbacks == 1)
    let abandoned = MacSettingsVisit(pane: .files, source: window, onReturn: { callbacks += 1 })
    abandoned.finish(restore: false)
    abandoned.finish(restore: true)
    precondition(callbacks == 1)
    window.endSheet(sheet)
    try await until("Sheet did not close") { window.attachedSheet == nil }
    host.show(.monitor)
    try await until("Failed to resume sampling") { host.performance.needsProcesses }
    window.performClose(nil)
    try await until("Closing the window did not clear the sampler") { host.window == nil && !host.performance.active }
    let shell = NSWindow(contentRect: .init(x: 80, y: 100, width: 320, height: 240),
      styleMask: [.titled, .closable], backing: .buffered, defer: false)
    shell.isReleasedWhenClosed = false
    defer { shell.close() }
    shell.makeKeyAndOrderFront(nil)
    host.show(.permissions, returningTo: shell)
    try await until("Permissions did not take focus") { host.window?.isKeyWindow == true }
    host.window?.performClose(nil)
    try await until("Closing permission tools did not return to host settings") {
      host.window == nil && shell.isKeyWindow && shell.isVisible
    }
    host.show(.permissions, returningTo: shell)
    try await until("Permissions did not reopen") { host.window?.isKeyWindow == true }
    shell.orderOut(nil)
    host.window?.performClose(nil)
    try await until("Permission tools did not close") { host.window == nil }
    precondition(!shell.isVisible)
    host.show(.duplicates)
    let folder = home.appendingPathComponent("working")
    try write("fixture", folder.appendingPathComponent("one"))
    try write("fixture", folder.appendingPathComponent("two"))
    host.review.start(.files(.duplicates, [folder]))
    try await until("Fixture scan did not complete") { host.review.report?.items.count == 2 }
    host.review.chooseSuggested(true)
    host.show(.permissions)
    try await until("Permission sheet did not appear") { host.permissionSheet && host.window?.attachedSheet != nil }
    precondition(host.page == .duplicates && host.review.selection.count == 1)
    host.permissionSheet = false
    try await until("Permission sheet did not close") { host.window?.attachedSheet == nil }
    precondition(host.review.selection.count == 1)
    host.review.start(.files(.duplicates, [home]))
    host.select(owner: owner + "-changed")
    precondition(host.window == nil && host.review.report == nil && host.review.request == nil)
    print("AppKit · native preview, Return dispatch, custom chrome, minimize, sheet focus, return to visible host, hidden host, retained selection, close and owner switch passed")
  }
}

