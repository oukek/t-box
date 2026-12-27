import AppKit
import Combine

extension MacToolChecks {
  /// Use the disposable CFFIXED_USER_HOME created by test-macos-tools.sh. Never
  /// install or run an application in the developer's real Applications folder.
  @MainActor static func liveCatalog() async throws {
    let fm = FileManager.default
    guard let test = ProcessInfo.processInfo.environment["CFFIXED_USER_HOME"],
      test == NSHomeDirectory(), test.hasPrefix(NSTemporaryDirectory()),
      URL(fileURLWithPath: test).lastPathComponent.hasPrefix("home-") else {
      throw NSError(domain: "Launcher test requires an isolated home", code: 1)
    }
    let folder = URL(fileURLWithPath: test).appendingPathComponent("Applications/CatalogFixture", isDirectory: true)
    defer { try? fm.removeItem(at: folder) }
    let id = "cn.example.catalog-" + UUID().uuidString.lowercased()
    let name = "ArkLive" + String(UUID().uuidString.prefix(6))
    let app = folder.appendingPathComponent(name + ".app", isDirectory: true)
    let renamed = folder.appendingPathComponent(name + "Renamed.app", isDirectory: true)
    let pending = folder.deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("Pending.app")
    func make(_ bundle: String, executable: String = "Fixture") throws {
      let binary = pending.appendingPathComponent("Contents/MacOS/" + executable)
      try write("fixture", binary)
      try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: binary.path)
      let data = ["CFBundleIdentifier": bundle, "CFBundlePackageType": "APPL", "CFBundleExecutable": executable]
      try PropertyListSerialization.data(fromPropertyList: data, format: .xml, options: 0)
        .write(to: pending.appendingPathComponent("Contents/Info.plist"))
      try fm.moveItem(at: pending, to: app)
    }
    let controller = LauncherController(worker: nil)
    defer { controller.reset() }
    func search() throws -> NSTextView {
      controller.toggle()
      guard let panel = NSApp.windows.first(where: { $0.isVisible && $0.title == "方舟快速启动" }),
        let editor = panel.firstResponder as? NSTextView else { throw NSError(domain: "No launcher", code: 2) }
      editor.insertText(name, replacementRange: NSRange(location: NSNotFound, length: 0))
      return editor
    }
    let editor = try search()
    try await until("Initial search did not settle") { controller.results.message.isEmpty }
    func found(_ bundle: String, at path: URL) -> Bool {
      controller.results.items.contains { item in
        guard case .application(let url, let actual) = item.target else { return false }
        return actual == bundle && url.standardizedFileURL.path == path.standardizedFileURL.path
      }
    }
    let now = { ProcessInfo.processInfo.systemUptime }
    var start = now()
    try fm.createDirectory(at: folder, withIntermediateDirectories: true)
    try make(id)
    try await until("App installation was missed with a live query") { found(id, at: app) }
    let install = now() - start
    start = now()
    try fm.moveItem(at: app, to: renamed)
    try await until("App rename was missed") { found(id, at: renamed) && !found(id, at: app) }
    let move = now() - start
    start = now()
    try fm.removeItem(at: renamed)
    try await until("Uninstalled app remained searchable") {
      !controller.results.items.contains(where: { $0.id == "mac:" + id })
    }
    let uninstall = now() - start
    precondition(editor.string == name)
    controller.hide()
    try make(id)
    let reopened = try search()
    try await until("Reopening inside the old 30s cache window kept stale results") { found(id, at: app) }
    try fm.removeItem(at: app)
    try make(id + ".new", executable: "NewFixture")
    try await until("Replaced app retained a cached identifier or executable") { found(id + ".new", at: app) && !found(id, at: app) }
    precondition(reopened.string == name && LocalApplications.identifier(at: app) == id + ".new")
    try fm.removeItem(at: app.appendingPathComponent("Contents/MacOS/NewFixture"))
    precondition(LocalApplications.identifier(at: app) == nil)
    try await until("Bundle missing its executable remained searchable") { !found(id + ".new", at: app) }
    print(String(format: "Live launcher · install %.2fs, rename %.2fs, delete %.2fs, reopen and replace passed", install, move, uninstall))
  }

  /// Opt in because the machine must have enough free space and unrelated
  /// writes can hide the measured delta. Never touch the user's Trash.
  @MainActor static func liveSpace() async throws {
    let fm = FileManager.default
    let root = try fixture()
    defer { try? fm.removeItem(at: root) }
    let url = root.appendingPathComponent("disk-probe")
    let monitor = MacPerformance()
    defer { monitor.reset() }
    let uuid = UUID()
    monitor.listen(uuid, .forTool(.space))
    try await until("Missing initial disk reading") { monitor.snapshot.disk != nil }
    guard let initial = monitor.snapshot.disk, initial.free > 2 << 30,
      MacCapacity.disk(at: root)?.total == initial.total else { throw NSError(domain: "Test volume unavailable", code: 3) }
    let clock = { ProcessInfo.processInfo.systemUptime }
    try await Task.detached(priority: .utility) {
      var data = Data(count: 1 << 20)
      data.withUnsafeMutableBytes { bytes in arc4random_buf(bytes.baseAddress!, bytes.count) }
      guard FileManager.default.createFile(atPath: url.path, contents: nil) else { throw CocoaError(.fileWriteUnknown) }
      let handle = try FileHandle(forWritingTo: url)
      defer { try? handle.close() }
      for _ in 0..<128 { try handle.write(contentsOf: data) }
      try handle.synchronize()
    }.value
    let written = clock()
    try await until("Disk did not report the write") {
      guard let disk = monitor.snapshot.disk else { return false }
      return initial.free - disk.free > 64 << 20
    }
    let low = monitor.snapshot.disk!
    let afterWrite = clock() - written
    try fm.removeItem(at: url)
    let deleted = clock()
    try await until("Disk did not report the deletion") {
      guard let disk = monitor.snapshot.disk else { return false }
      return disk.free - low.free > 64 << 20
    }
    let high = monitor.snapshot.disk!
    precondition(low.freeLabel != high.freeLabel)
    print("Live disk · \(initial.freeLabel) → \(low.freeLabel) → \(high.freeLabel)",
      String(format: "· 128 MiB write %.2fs, deletion %.2fs", afterWrite, clock() - deleted))
  }

  @MainActor static func liveDetails() async throws {
    let monitor = MacPerformance()
    defer { monitor.reset() }
    let id = UUID(), second = UUID()
    var volumes = 0, traffic = 0, rankings = 0
    let listeners = [
      monitor.details.$hardware.sink { if $0?.volumes.isEmpty == false { volumes += 1 } },
      monitor.details.$traffic.sink { if case .rows = $0 { traffic += 1 } },
      monitor.$snapshot.sink { if $0.processesRead && !$0.apps.isEmpty { rankings += 1 } }
    ]
    defer { withExtendedLifetime(listeners) {} }
    monitor.listen(id, .forTool(.hardware))
    monitor.listen(second, .forTool(.network))
    try await until("Hardware or network details did not continue sampling") { volumes >= 2 && traffic >= 2 }
    monitor.listen(second, .panel)
    guard case .waiting = monitor.details.traffic else { throw NSError(domain: "Stale network rows", code: 4) }
    try await until("App ranking did not refresh") { rankings > 1 }
    let center = NSWorkspace.shared.notificationCenter
    await Task.detached { center.post(name: NSWorkspace.willSleepNotification, object: nil) }.value
    try await until("Sleep did not suspend all subscriptions") {
      !monitor.active && monitor.details.hardware == nil && monitor.snapshot.disk == nil
    }
    await Task.detached { center.post(name: NSWorkspace.didWakeNotification, object: nil) }.value
    try await until("Wake left stale gauges") {
      monitor.active && monitor.snapshot.disk != nil && monitor.snapshot.traffic != nil &&
        monitor.snapshot.cpu != nil && monitor.details.hardware != nil
    }
    monitor.listen(id, nil)
    monitor.listen(second, nil)
    precondition(!monitor.active && monitor.details.hardware == nil && monitor.snapshot.apps.isEmpty)
    print("Live details · \(volumes) volume reads, \(traffic) process traffic samples, refreshed ranking, sleep/wake and unsubscribe passed")
  }
}
