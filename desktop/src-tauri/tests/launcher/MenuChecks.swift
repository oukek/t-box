import SwiftUI
import AppKit

@MainActor
func testMenuPanels(_ fixture: URL) async throws {
  let raw = try JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as! [String: Any]
  let config = MenuPresentation.decode(raw["presentation"])
  precondition(config.panels.count == 5 && config.titles.count == 2 && config.selected == "provider-0")
  let status = MenuStatusDisplay()
  let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
  defer { status.apply(.empty, to: nil); NSStatusBar.system.removeStatusItem(item) }
  status.apply(config, to: item)
  let moment = Calendar(identifier: .gregorian).date(from: DateComponents(year: 2026, month: 12, day: 20, hour: 9, minute: 4, second: 5))!
  status.update(moment)
  let label = item.button?.accessibilityLabel() ?? ""
  precondition(item.button?.image?.isTemplate == true && label.contains("12月20日") && label.contains("09:04"))
  precondition(status.regions(in: item.button!.bounds).count == 2)
  precondition(status.interval == 60)
  func apply(_ title: [String: String]) {
    let value: [String: Any] = ["panels": [], "titles": [title], "icon": false]
    status.apply(.decode(value), to: item)
    status.update(moment)
  }
  apply(["format": "HH:mm:ss"])
  precondition(status.interval == 1 && item.button?.title == "09:04:05" && item.button?.image == nil)
  let hidden = MenuPresentation.decode(["panels": [], "titles": [["format": "HH:mm:ss"]], "icon": false])
  status.apply(hidden, to: nil)
  precondition(status.interval == nil)
  status.apply(hidden, to: item)
  precondition(status.interval == 1)
  apply(["format": "M月d日"])
  precondition(status.interval == nil && item.button?.title == "12月20日")
  apply(["text": "本机"])
  precondition(status.interval == nil && item.button?.title == "本机")
  for invalid in [["text":"a\nb"], ["text":"   "], ["format":"MMMM"], ["format":"年"], ["format":"HH:m"], ["format":"fake / data"], ["format":"HH:mm", "text":"bad"]] {
    apply(invalid)
    precondition(item.button?.title == "" && item.button?.image != nil && status.interval == nil)
  }
  let state = QuickMenuState()
  state.configure(config)
  var rows = try JSONDecoder().decode([QuickRow].self, from: JSONSerialization.data(withJSONObject: raw["rows"]!))
  rows.insert(QuickRow(id: "capture", title: "截图", detail: "", shortcut: "⌃⌘X", pinned: true, icon: nil, iconVariant: nil, input: nil), at: 0)
  state.rows = rows
  var chosen = "", cancelCount = 0
  var stale: ((Any?) -> Void)?
  state.choose = { chosen = $0 }
  state.session.call = { method, id, term, reply in
    if method == "panelCancel" { cancelCount += 1; reply(true); return }
    if method == "panelAction" {
      if term.contains("continue") {
        precondition(id == (raw["calculator"] as? [String: Any])?["ticket"] as? String)
        reply(raw["continued"])
        return
      }
      precondition(term.contains("next") && id == (raw["first"] as? [String: Any])?["ticket"] as? String)
      reply(raw["next"])
      return
    }
    precondition(method == "panel")
    switch id {
    case "provider-0": reply(raw["first"])
    case "provider-1": reply(raw["time"])
    case "provider-4": reply(raw["calculator"])
    default: stale = reply
    }
  }
  // The native status button remains the popover anchor, including when the
  // stacked gauge is placed between two application titles.
  let traffic: [String: Any] = ["panels": [], "icon": true,
    "titles": [["text": "本机"], ["metric": "network", "appId": "@monitor"], ["format": "HH:mm"]]]
  status.apply(.decode(traffic), to: item)
  let width = item.length
  precondition(width > 0 && item.button?.accessibilityLabel()?.contains("本机  上传") == true)
  try await checkStatusMenuPlacement(state, button: item.button!)
  precondition(item.length == width && item.button?.image?.isTemplate == true)
  status.apply(config, to: item)
  precondition(item.length > 0 && item.button?.accessibilityLabel()?.contains(":") == true)
  state.begin(availableWidth: 540)
  precondition(state.session.request == nil && state.selected == nil)
  state.end()
  state.begin(availableWidth: 940)
  precondition(state.session.content?.primary == "open" && state.session.error.isEmpty)
  try await checkCalendarFrames(raw)
  let output = ProcessInfo.processInfo.environment["ARK_MENU_TEST_OUTPUT"]
  if let output {
    try await renderMenu(state, folder: URL(fileURLWithPath: output), name: "menu-calendar")
  }
  state.session.invoke("next")
  precondition(state.session.error.isEmpty && !state.session.busy)
  state.query = "日历"
  state.refreshForClockChange()
  precondition(state.query == "日历" && state.selected == "provider-0" && state.session.content != nil)
  state.query = ""
  state.activate(rows[2])
  precondition(state.selected == "provider-1" && state.session.content != nil && chosen.isEmpty)
  state.activate(rows[2])
  precondition(chosen == rows[2].id)
  if let output {
    try await renderMenu(state, folder: URL(fileURLWithPath: output), name: "menu-clock")
  }
  state.select("provider-2")
  precondition(state.session.busy)
  state.refreshForClockChange()
  precondition(state.session.busy && state.selected == "provider-2")
  state.select("provider-4")
  precondition(state.session.content != nil && state.session.name == "计算器")
  stale?(raw["first"])
  precondition(state.session.name == "计算器" && !state.session.busy)
  state.session.invoke("continue")
  precondition(!state.session.busy && state.session.error.isEmpty && !state.session.queueEdit({}))
  precondition(state.session.content?.actions?.contains { $0.id == "key-plus" } == true)
  let prior = cancelCount
  state.reload()
  precondition(cancelCount == prior + 1 && state.session.content != nil)
  state.configure(.empty)
  precondition(state.selected == nil && state.session.content == nil)
  state.configure(config)
  precondition(state.selected == "provider-0")
  state.end()
  precondition(state.session.content == nil && state.session.request == nil && state.selected == nil)
  try await checkHostActions(state, config, output)
  print("Menu bar · registered app previews, status formats, timer cadence, scoped actions, reload, late results and removal passed")
}

// Exercise the SwiftUI controls in an isolated menu. Not connected to NSApp.terminate.
@MainActor
private func checkHostActions(_ state: QuickMenuState, _ config: MenuPresentation, _ output: String?) async throws {
  let monitor = MenuPresentation.Entry(id: MacTool.monitor.id, appId: MacTool.monitor.provider, name: "系统监控")
  state.configure(MenuPresentation(panels: config.panels + [monitor], selected: config.selected,
                                   icon: config.icon, titles: config.titles))
  var chosen = [String]()
  state.choose = { chosen.append($0) }
  state.startCleanup = { chosen.append("scan") }
  defer { state.end(); state.choose = nil; state.startCleanup = nil }
  let modes: [(String, String?, CGSize)] = [
    ("combined", nil, CGSize(width: 900, height: 600)),
    ("compact", nil, CGSize(width: 324, height: 370)),
    ("date", config.selected, CGSize(width: 424, height: 510)),
    ("monitor", monitor.id, CGSize(width: 510, height: 380)),
  ]
  for (name, id, available) in modes {
    state.begin(availableWidth: available.width, standalone: id)
    state.refreshForClockChange()
    precondition(state.standalone == id)
    let host = NSHostingView(rootView: QuickMenu(state: state, available: available)
      .environment(\.colorScheme, .light).background(Color.white))
    let win = NSPanel(contentRect: CGRect(origin: .zero, size: host.fittingSize),
                      styleMask: [.nonactivatingPanel, .borderless], backing: .buffered, defer: false)
    win.isReleasedWhenClosed = false
    win.contentView = host
    win.center()
    win.orderFrontRegardless()
    defer { win.close(); state.end() }
    try await Task.sleep(nanoseconds: 170_000_000)
    host.layoutSubtreeIfNeeded()
    guard host.bounds.height <= available.height && host.bounds.width <= available.width else {
      throw NSError(domain: "Menu outside available area: \(name) \(host.bounds)", code: 1)
    }
    if let output, let bitmap = host.bitmapImageRepForCachingDisplay(in: host.bounds) {
      host.cacheDisplay(in: host.bounds, to: bitmap)
      try bitmap.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: output)
        .appendingPathComponent("actions-\(name).png"))
    }
    // Hit-test inside this panel only. No event tap or system-wide mouse events.
    let footerWidth: CGFloat = name == "combined" ? 300 : host.bounds.width
    for command in (name == "monitor" ? ["scan", "show", "quit"] : ["show", "quit"]) {
      chosen = []
      let point = NSPoint(x: command == "show" ? 62 : footerWidth - 62, y: command == "scan" ? host.bounds.height - 33 : 24)
      for kind: NSEvent.EventType in [.leftMouseDown, .leftMouseUp] {
        let event = NSEvent.mouseEvent(with: kind, location: point, modifierFlags: [],
          timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: win.windowNumber,
          context: nil, eventNumber: 0, clickCount: 1, pressure: 1)!
        win.sendEvent(event)
      }
      try await Task.sleep(nanoseconds: 60_000_000)
      guard chosen == [command] else { throw NSError(domain: "Missing menu control \(name) / \(command)", code: 2) }
    }
  }
  print("Menu bar · cleanup scan pressed in monitor, Open and Quit pressed in combined, narrow, date and monitor panels")
}

// Render the actual SwiftUI tree. Checking that content != nil alone would miss
// the two disabled-state flashes during an action and its background refresh.
@MainActor
private func checkCalendarFrames(_ raw: [String: Any]) async throws {
  let session = ApplicationPanel()
  let request = LauncherRequest(id: "app:fixture", term: "", search: false, symbolic: false, panelId: "fixture")
  var pending = [(Any?) -> Void]()
  session.call = { method, _, _, reply in
    if method == "panelCancel" { reply(true) } else { pending.append(reply) }
  }
  session.present(request, name: "日历", implicit: true)
  pending.removeFirst()(raw["first"])
  let header = session.content?.view.children?.first?.children ?? []
  precondition(header.first { $0.action == "previous" }?.icon == .left)
  precondition(header.first { $0.action == "next" }?.icon == .right)
  let view = NSHostingView(rootView: ApplicationPanelView(session: session, previewing: true)
    .environment(\.colorScheme, .dark).background(Color.black))
  let window = NSPanel(contentRect: NSRect(x: -6000, y: -6000, width: 510, height: 460),
                       styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
  window.isReleasedWhenClosed = false
  window.contentView = view
  defer { window.close(); session.cancel() }
  func brightness() async throws -> Int {
    try await Task.sleep(nanoseconds: 80_000_000)
    view.layoutSubtreeIfNeeded()
    guard let bitmap = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { fatalError("Missing calendar image") }
    view.cacheDisplay(in: view.bounds, to: bitmap)
    guard let data = bitmap.bitmapData, bitmap.bitsPerSample == 8, bitmap.samplesPerPixel >= 3 else { fatalError("Invalid calendar image") }
    // Count high-contrast label pixels in one colour channel, ignoring alpha.
    var bright = 0
    for y in stride(from: 0, to: bitmap.pixelsHigh, by: 2) {
      let row = data + y * bitmap.bytesPerRow
      for x in stride(from: 0, to: bitmap.pixelsWide, by: 2) where row[x * bitmap.samplesPerPixel + 1] > 150 { bright += 1 }
    }
    precondition(bright > 100, "Calendar blanked")
    return bright
  }
  let initial = try await brightness()
  session.invoke("next")
  session.invoke("next")
  precondition(session.busy && pending.count == 1)
  let changing = try await brightness()
  precondition(abs(changing - initial) < initial / 50, "Month action dimmed the calendar")
  pending.removeFirst()(raw["next"])
  let local = try await brightness()
  session.present(request, name: "日历", implicit: true, force: true)
  let refreshing = try await brightness()
  precondition(abs(refreshing - local) < local / 50, "Agenda refresh dimmed the calendar")
  pending.removeFirst()(raw["ready"])
  precondition(!session.busy && session.error.isEmpty && session.content != nil)
  print("Calendar · stable action and refresh frames, accessible month navigation and duplicate click guard passed")
}

@MainActor
private func renderMenu(_ state: QuickMenuState, folder: URL, name: String) async throws {
  try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  let hosting = NSHostingView(rootView: QuickMenu(state: state).environment(\.colorScheme, .dark)
    .background(Color(nsColor: NSColor(srgbRed: 0.14, green: 0.175, blue: 0.20, alpha: 1))))
  let rect = CGRect(origin: .zero, size: hosting.fittingSize)
  precondition((690...850).contains(rect.width) && (490...530).contains(rect.height))
  let window = NSPanel(contentRect: rect, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
  window.isReleasedWhenClosed = false
  window.appearance = NSAppearance(named: .darkAqua)
  window.contentView = hosting
  window.center()
  window.orderFrontRegardless()
  defer { window.close() }
  try await Task.sleep(nanoseconds: 220_000_000)
  hosting.layoutSubtreeIfNeeded()
  guard let bitmap = hosting.bitmapImageRepForCachingDisplay(in: hosting.bounds) else { fatalError("Menu bitmap") }
  hosting.cacheDisplay(in: hosting.bounds, to: bitmap)
  try bitmap.representation(using: .png, properties: [:])!.write(to: folder.appendingPathComponent(name + ".png"))
}

@MainActor
private func checkStatusMenuPlacement(_ state: QuickMenuState, button: NSStatusBarButton) async throws {
  let short = NSRect(x: -960, y: 90, width: 960, height: 480)
  let small = QuickMenuPopover.available(in: short)
  let compact = NSHostingView(rootView: QuickMenu(state: state, available: small))
  precondition(compact.fittingSize.height <= small.height && compact.fittingSize.width <= small.width)
  let narrow = QuickMenuPopover.available(in: NSRect(x: 1450, y: -120, width: 580, height: 600))
  precondition(!QuickMenuState.canSplit(narrow.width))
  let popover = NSPopover()
  popover.animates = false
  // This test closes it explicitly. Unrelated focus changes must not dismiss it
  // between the calendar and clock assertions.
  popover.behavior = .applicationDefined
  try await PluginTests.wait { button.window?.screen != nil && (button.window?.frame.height ?? 0) > 1 }
  defer { popover.close(); state.end() }
  for _ in 0..<2 {
    try await Task.sleep(nanoseconds: 150_000_000)
    QuickMenuPopover.show(popover, anchoredTo: button, state: state)
    for id in ["provider-0", "provider-1", "provider-0"] {
      state.select(id)
      try await Task.sleep(nanoseconds: 80_000_000)
      guard let view = popover.contentViewController?.view, let window = view.window,
            let screen = button.window?.screen else { preconditionFailure("Missing status item popover") }
      let content = window.convertToScreen(view.convert(view.bounds, to: nil))
      precondition(screen.visibleFrame.contains(content), "Menu content is cut off: \(content) on \(screen.visibleFrame)")
    }
    popover.close()
    state.end()
  }
}
