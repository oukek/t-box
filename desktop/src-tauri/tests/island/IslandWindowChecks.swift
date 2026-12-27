import AppKit
import CryptoKit
import SwiftUI

extension IslandChecks {
  @MainActor static func native(_ json: [String: Any], _ output: URL) async throws {
    let native = IslandGeometry.connected()
    let virtual = IslandGeometry(display: 1, builtin: true, mirrored: false,
      frame: .init(x: 0, y: 0, width: 1512, height: 982), safeTop: 32,
      left: .init(x: 0, y: 950, width: 663.5, height: 32), right: .init(x: 848.5, y: 950, width: 663.5, height: 32))!
    var geometry = native ?? virtual
    var connected = true
    var full = false
    let performance = MacPerformance()
    let board = NSPasteboard.withUniqueName()
    let key = SymmetricKey(size: .bits256)
    let clipboard = ClipboardHistory(board: board) { owner in
      ClipboardStore(account: owner, base: URL(fileURLWithPath: CommandLine.arguments[1]), key: { key })
    }
    defer { clipboard.select(owner: nil); board.releaseGlobally() }
    let controller = IslandController(monitor: performance, clipboard: clipboard,
      geometry: { connected ? geometry : nil }, spaceCheck: { _ in full })
    let model = controller.model
    defer { controller.reset() }
    var cancelled = Set<String>()
    var requested = Set<String>()
    var transferred: [[String: String]] = []
    var reads = 0
    let replies = json["entries"] as! [String: Any]
    model.call = { method, id, term, reply in
      if method == "islandFiles" {
        transferred = try! JSONSerialization.jsonObject(with: Data(term.utf8)) as! [[String: String]]
        reply(true)
        return
      }
      precondition(method == "island")
      let input = try! JSONSerialization.jsonObject(with: Data(term.utf8)) as! [String: String]
      if input["method"] == "panelCancel" { precondition(cancelled.insert(id).inserted); reply(true); return }
      precondition(!cancelled.contains(id))
      requested.insert(id)
      let key = input["id"]! + "." + input["size"]! + (input["term"] == "compose" ? ".compose" : "")
      reads += 1
      let entry = replies[key]
      DispatchQueue.main.async { reply(entry) }
    }
    let owner = "user:" + UUID().uuidString
    clipboard.select(owner: owner)
    board.clearContents()
    precondition(board.setString("冬日画册 · 样张校对", forType: .string))
    clipboard.setEnabled(true)
    controller.select(owner)
    controller.sync(json["catalog"])
    guard let screen = NSApp.windows.first(where: { $0.title == "方舟活动" && $0.isVisible }) else {
      preconditionFailure("Physical anchor not shown")
    }
    print("✓ \(native == nil ? "Synthetic" : "Physical built-in") cutout \(geometry.cutout), anchor \(screen.frame)")
    precondition(abs(screen.frame.midX - geometry.cutout.midX) < 1.1)
    precondition(!performance.active && !performance.needsProcesses && model.sessions.slots.count == 2)
    let activeApp = NSWorkspace.shared.frontmostApplication?.processIdentifier
    var pointer = CGPoint(x: screen.frame.midX, y: geometry.screen.maxY)
    controller.pointerLocation = { pointer }
    controller.pointer(true)
    try await wait(45)
    controller.pointer(false)
    try await wait(170)
    precondition(model.page == .rest && !performance.active)
    controller.pointer(true)
    try await wait(450)
    precondition(model.page == .glance)
    precondition(NSWorkspace.shared.frontmostApplication?.processIdentifier == activeApp)
    precondition(performance.active && !performance.needsProcesses)
    let window = try panel()
    precondition(!window.isKeyWindow && window.frame == geometry.panelFrame(.glance))
    try await until("First CPU delta") { performance.snapshot.cpu != nil }
    try capture(window, output, "glance")
    pointer = CGPoint(x: window.frame.midX, y: window.frame.midY)
    controller.pointer(false)
    controller.pointer(true)
    try await wait(260)
    precondition(model.page == .glance)
    pointer = .init(x: window.frame.midX, y: window.frame.minY - 50)
    controller.pointer(false)
    try await wait(460)
    precondition(model.page == .rest && !performance.active && !window.isVisible)
    model.activities.update(.init(tasks: [.init(id: "active", kind: "download", title: "画册",
      stage: "下载中", status: "running", progress: 50, retry: false)], unread: 0, notice: nil, messages: nil))
    let wings = screen.frame
    pointer = CGPoint(x: wings.minX + 12, y: wings.midY)
    controller.pointer(true)
    try await wait(210)
    precondition(model.page == .glance && screen.frame == wings)
    controller.pointer(false)
    try await wait(330)
    precondition(model.page == .glance && screen.frame.contains(pointer))
    pointer = CGPoint(x: wings.midX, y: wings.midY)
    controller.close()
    model.activities.update(.empty)
    try await wait(230)
    screen.sendEvent(NSEvent.mouseEvent(with: .leftMouseDown, location: CGPoint(x: 8, y: 1), modifierFlags: [],
      timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: screen.windowNumber, context: nil,
      eventNumber: 1, clickCount: 1, pressure: 1)!)
    try await wait(420)
    precondition(model.page == .home && model.sessions.slots.count == 5)
    precondition(model.sessions.slots.values.allSatisfy { $0.session.content != nil && $0.session.error.isEmpty })
    precondition(window.frame == geometry.panelFrame(.home) && !performance.needsProcesses)
    try await wait(2200)
    precondition(window.level.rawValue > NSWindow.Level.statusBar.rawValue)
    precondition(window.frame.contains(geometry.cutout) && window.frame.maxY == geometry.screen.maxY)
    try capture(window, output, "home")
    let homeIDs = model.sessions.slots.mapValues(\.id)
    _ = controller.drag(.init(x: geometry.cutout.midX, y: geometry.cutout.midY), entering: true)
    precondition(model.page == .drop)
    let target = controller.drag(.init(x: geometry.cutout.midX, y: geometry.cutout.minY - 100), entering: false)
    precondition(target == .application)
    try await wait(330)
    try capture(window, output, "drop")
    controller.dragExit()
    try await wait(70)
    controller.dragExit()
    try await wait(110)
    precondition(model.page == .home && model.sessions.slots.mapValues(\.id) == homeIDs)
    model.move(.edit)
    try await wait(330)
    try capture(window, output, "edit")
    model.arrange("month", column: 1, before: "today")
    model.arrange("clock", column: 0)
    model.arrange("thermal", column: 2)
    model.arrange("disk", column: 2, before: "thermal")
    precondition(model.editor.draft.layout.stacks[2] == ["monitor", "disk", "thermal"])
    model.arrange("thermal", column: 0, before: "clock")
    precondition(model.layout.stacks[0] == ["now", "thermal", "clock"])
    model.arrange("thermal", column: 0, removing: true)
    let beforeLimit = model.layout
    model.arrange("monitor", column: 1)
    precondition(model.layout == beforeLimit && !model.notice.isEmpty)
    model.editor.draft.stacks = nil
    model.refreshOverview()
    model.editor.draft.assign("weather", at: 1)
    model.editor.slot = 1
    model.editor.tab = 1
    _ = controller.drag(.init(x: geometry.cutout.midX, y: geometry.cutout.midY), entering: true)
    try await wait(85)
    model.cancelDrag()
    precondition(model.page == .edit && model.editor.draft.columns[1] == "weather" &&
      model.editor.slot == 1 && model.editor.tab == 1)
    escape(window)
    precondition(model.page == .home && model.preferences.columns[1] == "today")
    var custom = model.preferences
    custom.stacks = [["native.context","native.workspace"],["native.developer","native.meeting"],["native.text","native.translate"]]
    custom.scenes = IslandScenes(gestures: ["double":"native.workspace"])
    model.save(custom)
    precondition(model.gesture("double") && model.page == .detail("native.workspace"))
    model.move(.home)
    try await wait(335)
    try capture(window, output, "extensions")
    model.move(.drop)
    model.receiveText("#FF6600", target: .application)
    precondition(model.page == .detail("native.text") && model.input == "#FF6600")
    precondition(IslandText.suggestions(model.input).first?.1 == "rgb(255, 102, 0)")
    precondition(IslandText.kinds("（12+7）*2").contains("formula"))
    precondition(IslandText.kinds("https://example.org/").contains("url"))
    precondition(IslandText.suggestions("{\"a\": 1}").count == 2)
    model.move(.drop)
    model.receiveText("private", target: .shelf)
    precondition(model.workspace.groups[0].count == 1)
    model.workspace.prune(Date().addingTimeInterval(86401))
    precondition(model.workspace.groups[0].isEmpty)
    model.workspace.add("owner")
    let library = PluginLibrary(base: output.appendingPathComponent("test-extensions"))
    let worker = ProcessInfo.processInfo.environment["ARK_ISLAND_WORKER"].map { URL(fileURLWithPath:$0) }
    let plugins = LauncherPlugins(runner: PluginRunner(executable:worker), library:library)
    plugins.select(owner:owner)
    model.extensions.plugins = plugins
    plugins.onChange = { [weak model] in model?.reloadExtensions() }
    let manifest = PluginManifest(id:"demo.text", name:"Demo", version:"1.0.0", runtime:.javascript, entry:"main.js", keyword:"testdemo", island:.init(label:"文本", accepts:["text"], mini:.init(text:"文")))
    try manifest.validate()
    let code = "export function search(query) { return {view:{kind:'text',text:query || 'Demo'}} }"
    try library.install(.init(manifest:manifest,code:Data(code.utf8),html:nil), grants:[])
    precondition(model.receivers("hello").contains { $0.id == "plugin:demo.text" })
    model.deliver("hello", to:"plugin:demo.text")
    if worker != nil {
      for _ in 0..<70 where model.extensions.result("plugin:demo.text") == nil { try await wait(50) }
      precondition(model.extensions.result("plugin:demo.text") == "hello",
        "Plugin test: \(model.page), query=\(model.detailQuery), \(library.diagnostics), result=\(model.extensions.result("plugin:demo.text") ?? "missing")")
    }
    try library.uninstall("demo.text")
    precondition(!model.catalog.contains { $0.id == "plugin:demo.text" } && model.detailQuery.isEmpty)
    model.save(IslandPreferences())
    model.activate("monitor")
    precondition(performance.needsProcesses)
    try await wait(410)
    try capture(window, output, "monitor")
    model.back()
    precondition(!performance.needsProcesses)
    for key in ["focus", "today", "compose", "tray", "jobs", "music", "clipboard", "camera", "prompter", "devices", "weather", "provider.renamed-1", "provider.renamed-2"] {
      model.activate(key)
      try await wait(335)
      precondition(model.page == .detail(key) && !model.camera.running && !model.voice.speech)
      try capture(window, output, key)
      if key == "clipboard" { precondition(clipboard.current?.text == "冬日画册 · 样张校对") }
    }
    precondition(clipboard.entries.isEmpty && !clipboard.loading && clipboard.close == nil)
    model.activate("compose")
    try await wait(105)
    let draft = "暂未提交的速记"
    model.session("detail")!.fields["note"] = draft
    model.activities.post(.init(id: "notice.test", title: "测试", detail: "", icon: "bell", destination: "inbox"))
    precondition(model.page == .detail("compose") && model.activities.pending != nil && model.tappedAlert == nil)
    model.activities.dismiss(clear: true)
    _ = controller.drag(.init(x: geometry.cutout.midX, y: geometry.cutout.midY), entering: true)
    model.cancelDrag()
    precondition(model.session("detail")?.fields["note"] == draft)
    escape(window)
    precondition(model.page == .home)
    model.activate("compose")
    try await wait(120)
    precondition(model.session("detail")?.fields["note"] == draft)
    // Click the expanded menu strip beside the camera. Release menu hits
    // immediately, including when a reopen interrupts the closing animation.
    window.sendEvent(NSEvent.mouseEvent(with: .leftMouseDown,
      location: CGPoint(x: 45, y: window.frame.height - geometry.cutout.height / 2),
      modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
      context: nil, eventNumber: 2, clickCount: 1, pressure: 1)!)
    precondition(model.page == .rest && window.ignoresMouseEvents)
    try await wait(45)
    controller.toggle()
    try await wait(330)
    precondition(model.page == .home && window.isVisible && !window.ignoresMouseEvents && window.frame == geometry.panelFrame(.home))
    model.activate("compose")
    try await until("Draft after interrupted close") { model.session("detail")?.fields["note"] == draft }
    let file = URL(fileURLWithPath: CommandLine.arguments[1]).appendingPathComponent("example.txt")
    let bytes = Data("仅交给选中的应用".utf8)
    try bytes.write(to: file)
    _ = controller.drag(.init(x: geometry.cutout.midX, y: geometry.cutout.midY), entering: true)
    let location = CGPoint(x: geometry.cutout.midX, y: geometry.cutout.minY - 105)
    guard let drop = controller.drag(location, entering: false), drop == .application,
      let body = window.contentView as? IslandTrackingView else { preconditionFailure("Missing file destination") }
    body.dropped?([file], drop)
    try await until("File delivered") { model.page == .rest && !model.files.busy }
    precondition(transferred.count == 1 && transferred[0]["data"] == bytes.base64EncodedString() &&
      transferred[0]["name"] == file.lastPathComponent && transferred[0]["path"] == nil)
    transferred = []
    model.activate("tray")
    model.files.receive([file], at: .application)
    precondition(model.files.busy)
    controller.close()
    try await wait(240)
    precondition(!model.files.busy && transferred.isEmpty)
    controller.toggle()
    _ = controller.drag(.init(x: geometry.cutout.midX, y: geometry.cutout.midY), entering: true)
    guard let shelf = controller.drag(.init(x: location.x - 173, y: location.y), entering: false),
      shelf == .shelf else { preconditionFailure("Missing shelf destination") }
    body.dropped?([file], shelf)
    try await until("Private copy on shelf") { model.files.items.count == 1 }
    let item = model.files.items[0]
    precondition(item.record.temporary && item.url != file)
    model.files.toggle(item.id)
    model.files.process = { _ in preconditionFailure("Must not process into expiring folder") }
    precondition(model.files.tools.isEmpty)
    model.files.remove([item.id])
    try await until("Shelf cleanup") { model.files.items.isEmpty }
    let original = try Data(contentsOf: file)
    precondition(original == bytes)
    controller.close()
    try await wait(220)
    precondition(!window.isVisible && !performance.active && model.sessions.slots.count == 2)
    let date = MenuPresentation.decode(json["standalone"])
    let group = MenuStatusGroup(performance: performance)
    group.apply(date, enabled: true)
    let button = group.primaryButton!
    let monitor = MenuPresentation.Entry(id: MacTool.monitor.id, appId: MacTool.monitor.provider, name: "监控")
    let traffic = MenuPresentation.Title(format: nil, text: nil, metric: .network, appId: monitor.appId)
    let clock = MenuPresentation.Title(format: "HH:mm", text: nil, metric: nil, appId: nil)
    for icon in [true, false] {
      let mixed = MenuPresentation(panels: date.panels + [monitor], selected: date.selected, icon: icon,
                                   titles: [traffic] + date.titles + [clock])
      group.apply(mixed, enabled: true)
      try await wait(100)
      precondition(group.primaryButton === button)
      if icon, let image = button.image, let data = image.tiffRepresentation {
        let bitmap = NSBitmapImageRep(data: data)
        try bitmap?.representation(using: .png, properties: [:])?.write(to: output.appendingPathComponent("menu-group.png"))
      }
      let bounds = button.bounds
      let hits = (0..<Int(bounds.width)).map { group.target(at: CGPoint(x: $0, y: 8), in: bounds) }
      precondition(hits.first?.entry == (icon ? nil : monitor.id))
      precondition(hits.last?.entry == nil && hits.contains { $0.entry == monitor.id })
      precondition(hits.contains { $0.entry == "p-0" })
      precondition(hits.allSatisfy { $0.anchor.width > 0 && bounds.contains($0.anchor) })
      precondition(group.target(at: nil, in: bounds).entry == nil)
    }
    group.apply(.empty, enabled: false)
    precondition(group.primaryButton == nil)
    let menu = QuickMenuState(performance: performance)
    menu.configure(date)
    menu.session.call = { _, _, _, reply in reply(json["month"]) }
    menu.begin(availableWidth: 470, standalone: "p-0")
    precondition(menu.standalone == "p-0" && menu.session.content != nil)
    let host = NSHostingView(rootView: QuickMenu(state: menu).environment(\.colorScheme, .light).background(.white))
    let frame = CGRect(origin: .zero, size: host.fittingSize)
    precondition(frame.width <= 470 && frame.height <= 510)
    let month = NSPanel(contentRect: frame, styleMask: [.nonactivatingPanel, .borderless], backing: .buffered, defer: false)
    month.contentView = host
    month.isReleasedWhenClosed = false
    month.center()
    month.orderFrontRegardless()
    try await wait(140)
    try capture(month, output, "standalone")
    month.orderOut(nil)
    menu.end()
    let activityIDs = model.sessions.slots.mapValues(\.id)
    controller.suppress(.popover, true)
    precondition(controller.windowIDs.isEmpty && activityIDs == model.sessions.slots.mapValues(\.id))
    controller.suppress(.popover, false)
    precondition(activityIDs == model.sessions.slots.mapValues(\.id))
    controller.toggle()
    try await wait(60)
    let old = model.session("column.1.first")!
    controller.sync((json["catalog"] as! [[String: Any]]).filter { $0["role"] as? String != "schedule" })
    precondition(old.content == nil && old.request == nil && model.activities.meeting == nil && model.session("column.1.second") != nil)
    controller.sync(json["catalog"])
    model.move(.rest)
    try await wait(100)
    model.activities.post(.init(id: "meeting.test", title: "提醒", detail: "", icon: "calendar", destination: "today"))
    precondition(model.page == .alert && model.tappedAlert != nil)
    controller.sync((json["catalog"] as! [[String: Any]]).filter { $0["role"] as? String != "schedule" })
    precondition(model.page == .rest && model.tappedAlert == nil && model.activities.pending == nil)
    controller.sync(json["catalog"])
    controller.suppress(.capture, true)
    precondition(model.page == .rest && controller.windowIDs.isEmpty && !performance.active && model.sessions.slots.isEmpty)
    controller.suppress(.locked, true)
    controller.suppress(.capture, false)
    precondition(controller.windowIDs.isEmpty)
    controller.suppress(.locked, false)
    precondition(!controller.windowIDs.isEmpty)
    full = true
    controller.updateEnvironment()
    precondition(controller.windowIDs.isEmpty)
    full = false
    connected = false
    controller.updateEnvironment()
    precondition(!controller.supported && controller.commands.isEmpty && controller.windowIDs.isEmpty)
    connected = true
    geometry = native ?? virtual
    controller.updateEnvironment()
    precondition(controller.supported && controller.commands.count == 2)
    controller.select("other-" + owner)
    precondition(model.workspace.groups[0].isEmpty && model.input.isEmpty && model.meetingStart == nil)
    precondition(model.sessions.slots.isEmpty && model.files.selected.isEmpty && model.activities.meeting == nil && !model.camera.running && model.draftNote == nil)
    controller.reset()
    precondition(!performance.active && controller.windowIDs.isEmpty)
    precondition(requested == cancelled)
    print("✓ Hover, reversal, dashboard, drag, file dispatch, editor state, draft, clipboard, all details, date menu, alert and revocation. \(reads) reads, \(cancelled.count) disposals")
  }

  @MainActor static func escape(_ window: NSWindow) {
    window.sendEvent(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0,
      windowNumber: window.windowNumber, context: nil, characters: "\u{1B}", charactersIgnoringModifiers: "\u{1B}",
      isARepeat: false, keyCode: 53)!)
  }
  static func wait(_ milliseconds: UInt64) async throws {
    try await Task.sleep(nanoseconds: milliseconds * 1_000_000)
  }
  @MainActor static func panel() throws -> NSWindow {
    guard let result = NSApp.windows.first(where: { $0.title == "方舟灵动岛" && $0.isVisible }) else {
      throw NSError(domain: "Missing island window", code: 1)
    }
    return result
  }
  @MainActor static func capture(_ window: NSWindow, _ root: URL, _ name: String) throws {
    guard let host = window.contentView else { preconditionFailure("Missing view") }
    host.layoutSubtreeIfNeeded()
    guard let bitmap = host.bitmapImageRepForCachingDisplay(in: host.bounds) else { preconditionFailure("No bitmap") }
    host.cacheDisplay(in: host.bounds, to: bitmap)
    let file = root.appendingPathComponent(name + ".png")
    try bitmap.representation(using: .png, properties: [:])!.write(to: file)
  }
}
