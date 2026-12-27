import AppKit
import SwiftUI

final class DemoSampler: MacSampling {
  func reset() {}
  func read(_ metrics: Set<MacGauge>, processOwners: [pid_t: MacAppUsage.App]?, includeApps: Bool) -> MacSnapshot {
    var sample = MacSnapshot()
    sample.cpu = 24
    sample.gpu = 11
    sample.disk = .init(total: 1_000_000_000_000, free: 426_000_000_000)
    sample.memory = .init(ram: .init(total: 32 << 30, free: 13 << 30), wired: 3 << 30,
      compressed: 1 << 30, cached: 8 << 30, swap: 0, pressure: 1, freePages: 1 << 30, inactive: 8 << 30, purgeable: 0, swapOuts: 0)
    sample.sensors = .init(cpu: 52.4, fans: [1600, 1840])
    sample.history = (0..<60).map { n in
      let t = Double(n)
      let down = 3_000_000 * (0.9 + 0.4 * cos(t * 0.3) + 0.3 * sin(t * 0.8) + 0.15 * sin(t * 2))
      let up = 500_000 * (1 + 0.6 * cos(t * 0.5))
      return MacTraffic(incoming: Int64(down), outgoing: Int64(up))
    }
    sample.traffic = sample.history.last
    if includeApps {
      sample.processesRead = true
      for (index, name) in ["浏览器", "方舟", "设计工作台", "邮件", "日历", "音乐", "备忘录", "访达"].enumerated() {
        let pid = pid_t(index + 2)
        let bytes: Int64 = Int64(3400 / (index + 1)) << 20
        let count = index < 3 ? 4 - index : 0
        let main = MacProcessInfo(pid: pid, parent: 1, start: 0, name: name, bytes: bytes / Int64(count + 1))
        let children = (0..<count).map { i in
          MacProcessInfo(pid: pid_t(300 + i), parent: pid, start: 0, name: "内容", bytes: main.bytes)
        }
        sample.apps.append(.init(process: main, app: .init(name: name, bundle: "test.synthetic", path: nil,
          canQuit: index != 1 && index != 7), children: children, bytes: bytes))
      }
    }
    return sample
  }
}

extension MacToolChecks {
  @MainActor private static func checkMenuRates() {
    var snapshot = MacSnapshot()
    snapshot.traffic = MacTraffic(incoming: 23_600, outgoing: 11_800)
    guard case .rates(let rows) = MenuBarReadout(.network, snapshot) else {
      preconditionFailure("Missing menu rates")
    }
    precondition(rows.map(\.label) == ["上传 11.8 K/s", "下载 23.6 K/s"])
    precondition(MenuBarReadout(.download, snapshot).label == "下载 23.6 K/s")
    precondition(MenuBarReadout(.upload, snapshot).label == "上传 11.8 K/s")
    precondition(MacGauge.network.display.1 == "↑ 11.8 K/s\n↓ 23.6 K/s")
    let cases: [(Int64?, String)] = [
      (nil, "采样中"), (0, "0 B/s"), (999, "999 B/s"), (1_000, "1.0 K/s"), (99_960, "100 K/s"),
      (999_499, "999 K/s"), (999_500, "1.0 M/s"), (8_300_000_000, "8.3 G/s"), (.max, "9.2 E/s"),
    ]
    for metric in [MacGauge.network, .upload, .download] {
      var sizes = [NSSize]()
      for (bytes, expected) in cases {
        snapshot.traffic = bytes.map { MacTraffic(incoming: $0, outgoing: $0) }
        snapshot.cpu = bytes == nil ? nil : bytes == 0 ? 0 : 100
        let field = MenuBarReadout(metric, snapshot)
        precondition(field.label.hasSuffix(expected), field.label)
        let mixed = MenuBarArtwork.image([.text("09:41"), field, MenuBarReadout(.cpu, snapshot)], icon: nil)
        precondition(mixed.isTemplate && mixed.size.height <= 22)
        sizes.append(mixed.size)
      }
      precondition(sizes.allSatisfy { $0 == sizes.first }, "A sample moved other menu-bar items")
    }
  }

  @MainActor static func panel() async throws {
    checkMenuRates()
    let performance = MacPerformance(sampler: DemoSampler())
    let tool = MacTool.monitor
    let raw: [String: Any] = [
      "titles": [["appId": tool.provider, "metric": "network"], ["appId": tool.provider, "metric": "memory"]],
      "icon": false, "selected": tool.id,
      "panels": [["appId": tool.provider, "id": tool.id, "name": tool.info.title],
        ["appId": "sample", "id": "p1", "name": "日历"],
        ["appId": "example", "id": "p2", "name": "计算器"]],
    ]
    let presentation = MenuPresentation.decode(raw)
    precondition(presentation.titles.count == 2 && presentation.selected == tool.id)
    for bad in [["appId": "sample", "metric": "cpu"], ["appId": "@monitor", "metric": "invalid"],
      ["appId": "@monitor", "metric": "cpu", "text": "bad"]] {
      var copy = raw
      copy["titles"] = [bad]
      precondition(MenuPresentation.decode(copy) == .empty)
    }
    let status = MenuStatusDisplay(performance: performance)
    let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    defer { NSStatusBar.system.removeStatusItem(item) }
    status.apply(presentation, to: item)
    let reserved = item.length
    guard let button = item.button, let placeholder = button.image else { preconditionFailure("Missing menu item") }
    precondition(reserved > 0 && button.imagePosition == .imageOnly && placeholder.isTemplate)
    try await until("Missing network title") { button.accessibilityLabel()?.contains("内存 59%") == true }
    precondition(performance.active && !performance.needsProcesses)
    precondition(button.accessibilityLabel()?.contains("上传 ") == true && button.accessibilityLabel()?.contains("下载 ") == true)
    precondition(item.length == reserved && button.image?.size == placeholder.size && button.image !== placeholder)
    let stable = button.image
    status.update(Date())
    precondition(button.image === stable, "An unchanged value should reuse the existing artwork")
    status.apply(presentation, to: nil)
    precondition(!performance.active)
    status.apply(presentation, to: item)
    try await until("Metric title failed to resume") { button.accessibilityLabel()?.contains("内存 59%") == true }
    precondition(item.length == reserved)
    status.apply(.decode(["panels": [], "titles": [["text": "本机"]], "icon": false]), to: item)
    precondition(item.length == NSStatusItem.variableLength && button.title == "本机" && button.image == nil)
    status.apply(.empty, to: item)
    precondition(item.length == NSStatusItem.squareLength && button.title.isEmpty && button.image != nil)
    status.apply(.empty, to: nil)
    let menu = QuickMenuState(performance: performance)
    menu.configure(presentation)
    var chosen = ""
    var forwarded = 0
    menu.choose = { chosen = $0 }
    menu.session.call = { _, _, _, reply in forwarded += 1; reply(nil) }
    let rows = [MacTool.monitor, .clean, .large, .photos, .network, .applications].map { tool in
      QuickRow(id: tool.id, title: tool.info.title, detail: "", shortcut: "", pinned: true, icon: nil, iconVariant: nil, input: nil)
    }
    menu.rows = rows
    menu.begin(availableWidth: 940)
    precondition(menu.session.request == nil && menu.selected == tool.id && forwarded == 0)
    menu.activate(rows[0])
    precondition(chosen == tool.id)
    menu.reload()
    precondition(forwarded == 0 && performance.needsProcesses)
    menu.end()
    precondition(!performance.active)
    menu.begin(availableWidth: 940)
    precondition(performance.needsProcesses)
    let small = QuickMenuPopover.available(in: NSRect(x: 0, y: 0, width: 720, height: 442))
    let compact = NSHostingView(rootView: QuickMenu(state: menu, available: small))
    precondition(compact.fittingSize.width <= small.width && compact.fittingSize.height <= small.height)
    let matches = MacTool.allCases.map { tool in
      LauncherItem(id: tool.id, title: tool.info.title, subtitle: "", target: .workspace(tool.id),
        aliases: tool.info.aliases, previewId: tool.showsPreview ? tool.id : nil)
    }
    for term in ["内存", "CPU", "释放内存", "内存排行", "风扇", "温度"] {
      precondition(LauncherItem.search(term, in: matches, recent: []).first?.id == tool.id)
    }
    precondition(LauncherItem.search("网速", in: matches, recent: []).first?.id == MacTool.network.id)
    for term in ["ZIP", "压缩", "解压", "压缩图片", "新建文件", "访达右键", "剪切"] {
      precondition(LauncherItem.search(term, in: matches, recent: []).first?.id == MacTool.finder.id)
    }
    for term in ["系统权限", "磁盘权限", "完全磁盘访问权限", "全盘访问", "磁盘全权限", "文件与文件夹", "授权"] {
      precondition(LauncherItem.search(term, in: matches, recent: []).first?.id == MacTool.permissions.id)
    }
    precondition(MacTool(command: "machine:anything") == nil)
    if let output = ProcessInfo.processInfo.environment["ARK_MAC_TOOLS_PREVIEWS"] {
      let folder = URL(fileURLWithPath: output, isDirectory: true)
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      let seed = UUID()
      performance.listen(seed, .panel)
      try await until("Preview did not get an initial sample") { performance.snapshot.processesRead }
      for dark in [true, false] {
        try await render(QuickMenu(state: menu), directory: folder, file: dark ? "menu-dark" : "menu",
          size: CGSize(width: 811, height: 510), dark: dark)
      }
      menu.begin(standalone: tool.id)
      for width: CGFloat in [510, 340] {
        let size = CGSize(width: width, height: 510)
        try await render(QuickMenu(state: menu, available: size), directory: folder,
                         file: "monitor-menu-\(Int(width))", size: size, dark: false)
      }
      menu.begin(availableWidth: 940)
      let group = try fixture()
      let board = NSPasteboard.withUniqueName()
      defer { board.releaseGlobally(); try? FileManager.default.removeItem(at: group) }
      let finder = FinderController(mailbox: FinderMailbox(root: group), board: board)
      let hub = MacToolsHub(performance: performance, finder: finder)
      hub.select(owner: "fixture-" + UUID().uuidString)
      for page in [MacTool.monitor, .clean, .protection, .photos, .duplicates, .finder] {
        precondition(hub.navigate(page))
        try await render(MacToolsRoot(hub: hub), directory: folder, file: page.rawValue,
          size: CGSize(width: 934, height: 650), dark: false)
      }
      let permissions = MacPermissionsView(finder: finder, trash: hub.trash, inspect: {
        MacPermissionSnapshot(states: [.disk: MacDiskAccess.available.status, .files: .managed("按文件夹授权"),
          .photos: .active("部分照片"), .microphone: .disabled("未允许"), .screen: .active("可录屏"),
          .notifications: .notRequested, .login: .enabled])
      })
      for dark in [true, false] {
        try await render(permissions, directory: folder, file: dark ? "permissions-narrow" : "permissions",
          size: dark ? CGSize(width: 530, height: 395) : CGSize(width: 720, height: 870), dark: dark)
        let guide = MacPermissionGuide(pane: dark ? .microphone : .disk, reviewing: false,
          app: URL(fileURLWithPath: "/Applications/T方舟.app"), moved: {}, reopen: {}, done: {})
        let fit = NSHostingView(rootView: guide).fittingSize
        precondition(fit.width == 284 && fit.height <= 385 && fit.height > 140)
        try await render(guide, directory: folder, file: dark ? "guide-mic" : "guide-disk",
          size: CGSize(width: fit.width + 20, height: fit.height + 20), dark: dark)
      }
      var partial = MacScanProgress()
      let home = FileManager.default.homeDirectoryForCurrentUser
      for component in ["Library/Mail", "Downloads/示例"] {
        let path = home.appendingPathComponent(component)
        partial.skip(NSError(domain: NSPOSIXErrorDomain, code: Int(EPERM)), at: path, otherwise: "不可读")
      }
      partial.skip("跳过链接、挂载点或云端占位文件")
      let scope = group.appendingPathComponent("review")
      try write("sample", scope.appendingPathComponent("demo"))
      hub.review.start(.files(.space, [scope]))
      try await until("Preview scan timed out") { hub.review.report != nil }
      hub.review.permissionReturn()()
      try await render(MacReviewSheet(model: hub.review, sheet: .issues(partial), tool: .space),
        directory: folder, file: "scan-issues", size: CGSize(width: 518, height: 480), dark: false)
      performance.listen(seed, nil)
      hub.reset()
    }
    menu.end()
    performance.reset()
    print("Panels · native-only toolbar, status title resume, menu routing, shortcut aliases and narrow layouts passed")
  }

  @MainActor private static func render<V: View>(_ root: V, directory: URL, file: String, size: CGSize, dark: Bool) async throws {
    let color = dark ? NSColor(srgbRed: 0.14, green: 0.175, blue: 0.20, alpha: 1)
      : NSColor(srgbRed: 0.97, green: 0.976, blue: 0.979, alpha: 1)
    let view = NSHostingView(rootView: root.frame(width: size.width, height: size.height)
      .background(Color(nsColor: color)).environment(\.colorScheme, dark ? .dark : .light))
    let rect = CGRect(origin: .zero, size: size)
    let window = NSPanel(contentRect: rect, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
    window.contentView = view
    window.ignoresMouseEvents = true
    window.alphaValue = 0
    window.orderFrontRegardless()
    defer { window.close() }
    try await Task.sleep(nanoseconds: 300_000_000)
    try capture(view, directory: directory, file: file)
  }

  @MainActor static func capture(_ view: NSView, directory: URL, file: String) throws {
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    view.layoutSubtreeIfNeeded()
    guard let bitmap = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { preconditionFailure("Bitmap") }
    view.cacheDisplay(in: view.bounds, to: bitmap)
    try bitmap.representation(using: .png, properties: [:])!.write(to: directory.appendingPathComponent(file + ".png"))
  }
}

