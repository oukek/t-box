import SwiftUI
import AppKit
import Darwin

@main
struct IslandChecks {
  @MainActor static func main() async throws {
    NSApplication.shared.setActivationPolicy(.accessory)
    let root = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
    let output = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)
    let json = try JSONSerialization.jsonObject(with: Data(contentsOf: root.appendingPathComponent("fixture.json"))) as! [String: Any]
    if CommandLine.arguments.contains("--performance") {
      try await performance()
      print("Island regression completed")
      return
    }
    try layout()
    try files(root)
    try scripts(root)
    try await playback(root)
    reminders()
    try await weather()
    try await native(json, output)
    try await bridge(root, output)
    print("Island regression completed")
  }

  @MainActor static func layout() throws {
    let screen = CGRect(x: -1512, y: -720, width: 1512, height: 982)
    let left = CGRect(x: screen.minX, y: screen.maxY - 32, width: 663.5, height: 32)
    let right = CGRect(x: screen.maxX - 663.5, y: screen.maxY - 32, width: 663.5, height: 32)
    func geometry(_ builtin: Bool = true, _ mirror: Bool = false, _ safe: CGFloat = 32) -> IslandGeometry? {
      .init(display: 1, builtin: builtin, mirrored: mirror, frame: screen, safeTop: safe, left: left, right: right)
    }
    precondition(geometry(false) == nil && geometry(true, true) == nil && geometry(true, false, 0) == nil)
    let value = geometry()!
    precondition(value.cutout.width == 185 && value.cutout.height == 32)
    for page: IslandPage in [.home, .edit, .glance, .detail("monitor"), .drop, .alert] {
      let layout = value.frame(page.size)
      let rect = value.panelFrame(page)
      if page == .edit { precondition(rect.minY == screen.minY + 24) }
      precondition(rect.minY == layout.minY && layout.maxY == value.cutout.minY && rect.contains(value.cutout))
      precondition(rect.height == layout.height + value.cutout.height)
      let path = IslandTrackingView.silhouette(rect.size, in: rect)
      let flare = IslandPage.shoulder
      for x in [rect.minX + flare / 2, rect.maxX - flare / 2] {
        precondition(path.contains(.init(x: x, y: rect.maxY - 1)))
        precondition(!path.contains(.init(x: x, y: rect.maxY - flare / 2)))
      }
      for x in [rect.minX + flare, rect.midX, rect.maxX - flare] {
        precondition(path.contains(.init(x: x, y: screen.maxY - 0.5)))
      }
      precondition(screen.contains(rect) && rect.midX == value.cutout.midX && rect.maxY == screen.maxY)
    }
    let frame = value.frame(IslandPage.drop.size)
    let later = Date(timeIntervalSinceNow: 3600)
    let soon = Date(timeIntervalSinceNow: 450)
    precondition(IslandSurfaces.Badge.select(pending: nil, meeting: later, focus: true, music: true, task: false) == .focus)
    precondition(IslandSurfaces.Badge.select(pending: nil, meeting: soon, focus: true, music: true, task: false) == .meeting)
    for (i, target) in IslandDrop.allCases.enumerated() {
      let point = CGPoint(x: frame.minX + frame.width * (CGFloat(i) + 0.5) / 3, y: frame.midY)
      precondition(IslandSurfaces.dropTarget(at: point, in: frame) == target)
    }
    precondition(IslandSurfaces.dropTarget(at: .init(x: frame.midX, y: frame.maxY - 20), in: frame) == nil)
    let raw: [String: Any] = [kCGWindowLayer as String: 0, kCGWindowBounds as String: screen.dictionaryRepresentation]
    precondition(value.hasFullScreenWindow([raw], displayBounds: screen))
    precondition(!value.hasFullScreenWindow([], displayBounds: screen))
    for inset in [32, 33] {
      var rect = screen
      rect.origin.y += CGFloat(inset)
      rect.size.height -= CGFloat(inset)
      let window: [String: Any] = [kCGWindowLayer as String: 0, kCGWindowBounds as String: rect.dictionaryRepresentation]
      precondition(value.hasFullScreenWindow([window], displayBounds: screen) == (inset == 32))
    }
    precondition(IslandTiming.duration(from: .glance, to: .home, reduced: true) < 0.1)
    var prefs = IslandPreferences()
    prefs.assign("monitor", at: 0)
    precondition(prefs.columns == ["monitor", "today", "now"])
    prefs.assign("provider.example", at: 2)
    prefs.store("user:a")
    precondition(IslandPreferences.read("user:a") == prefs && IslandPreferences.read("user:b") != prefs)
    let shown = prefs.visibleColumns(available: ["monitor", "today", "now", "jobs"])
    precondition(Set(shown).count == 3 && !shown.contains("provider.example") && prefs.columns.last == "provider.example")
    print("✓ Screen bounds, mirrored and external displays, drop regions, reduced motion and account layout")
  }

  static func files(_ root: URL) throws {
    let temporary = root.appendingPathComponent("ephemeral")
    try FileManager.default.createDirectory(at: temporary, withIntermediateDirectories: true)
    let original = root.appendingPathComponent("原件.txt")
    let image = temporary.appendingPathComponent("临时.png")
    try Data("original".utf8).write(to: original)
    try Data([1, 2, 3, 4]).write(to: image)
    let shelf = IslandTrayStore(owner: "a", root: root, temporary: temporary)
    let other = IslandTrayStore(owner: "b", root: root, temporary: temporary)
    let start = Date()
    let files = try shelf.insert([original, image], now: start)
    let privateRows = try other.load()
    precondition(files.count == 2 && files[0].record.temporary && !files[1].record.temporary && privateRows.isEmpty)
    try FileManager.default.removeItem(at: image)
    let restored = try shelf.load()
    let snapshot = restored[0].url!
    precondition(snapshot.lastPathComponent == image.lastPathComponent && snapshot != image)
    let payload = try IslandTrayStore.payload([snapshot])
    precondition(payload.contains("AQIDBA==") && !payload.contains("original"))
    let duplicates = try shelf.insert([original])
    precondition(duplicates.count == 2)
    let stale = root.appendingPathComponent("旧文件.txt")
    try Data([0]).write(to: stale)
    let inserted = try shelf.insert([stale])
    try FileManager.default.removeItem(at: stale)
    let reread = try shelf.load()
    precondition(reread.first?.url == nil && reread.first?.id == inserted.first?.id)
    _ = try shelf.remove([inserted[0].id])
    let expired = try shelf.load(now: start.addingTimeInterval(IslandTrayStore.lifetime + 2))
    precondition(expired.count == 1 && !FileManager.default.fileExists(atPath: snapshot.path))
    let empty = try shelf.remove([expired[0].id])
    precondition(empty.isEmpty && FileManager.default.fileExists(atPath: original.path))
    let link = root.appendingPathComponent("shortcut")
    try FileManager.default.createSymbolicLink(at: link, withDestinationURL: original)
    precondition((try? shelf.insert([link])) == nil && (try? shelf.insert([temporary])) == nil)
    precondition((try? IslandTrayStore.payload(Array(repeating: original, count: 11))) == nil)
    print("✓ Tray reopen, per-user isolation, selected file bytes, stale references, expiry, symlinks and original preservation")
  }

  @MainActor static func scripts(_ root: URL) throws {
    let reader = IslandPrompter()
    reader.select("a", directory: root)
    reader.edit()
    reader.draft = "工作手记\n今天先读这一段。\n第二段内容。"
    reader.save()
    let first = reader.current!
    reader.select("b", directory: root)
    precondition(reader.scripts.isEmpty)
    reader.select("a", directory: root)
    precondition(reader.scripts.first == first)
    let offset = IslandScript.follow("今天先读这一段", in: first.text, after: 0)!
    precondition(offset > 0 && offset <= 1)
    precondition(IslandScript.follow("不相干的话", in: first.text, after: offset) == nil)
    let lyrics = IslandLyric.parse("[00:11.30][00:15.00]再来一次\n[00:03.01]第一句\n[ar:测试]")
    precondition(lyrics.count == 3 && lyrics.first?.text == "第一句" && lyrics.last?.time == 15)
    if NSWorkspace.shared.urlForApplication(withBundleIdentifier: IslandPlayer.music.bundleID) != nil {
      for op in [IslandPlayer.Operation.read, .toggle, .previous, .next, .seek(123.5)] {
        var error: NSDictionary?
        let source = IslandPlayer.music.script(op, metadata: true)
        guard NSAppleScript(source: source)?.compileAndReturnError(&error) == true else { fatalError("Music syntax: \(String(describing: error))") }
      }
    }
    print("✓ Local prompt library, speech matching, timed lyrics and Music command compilation (no Apple events sent)")
  }

  @MainActor static func reminders() {
    let suite = "island.alerts.tests." + UUID().uuidString
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let live = IslandActivities(defaults: defaults)
    let owner = UUID().uuidString
    live.select(owner)
    let now = Date()
    let start = now.timeIntervalSince1970 * 1000
    let focus = PanelActivity(id: "a", title: "专注", detail: "", startsAt: nil, endsAt: start + 10000,
                              remindAt: start + 10000, action: nil, remainingMs: 10000)
    var alerts: [IslandAlert] = []
    live.deliver = { item in alerts.append(item); return true }
    live.sync(.focus, focus, now: now)
    live.evaluate(now.addingTimeInterval(12))
    live.evaluate(now.addingTimeInterval(13))
    precondition(alerts.count == 1 && live.focus == nil)
    live.select(owner)
    live.sync(.focus, focus, now: now.addingTimeInterval(14))
    precondition(alerts.count == 1)
    live.snooze(alerts[0], now: now)
    live.evaluate(now.addingTimeInterval(301))
    precondition(alerts.count == 2)
    live.select(owner + "-other")
    precondition(live.banner == nil && live.pending == nil)
    live.sync(.focus, focus, now: now)
    live.sync(.focus, nil, now: now.addingTimeInterval(11))
    live.evaluate(now.addingTimeInterval(14))
    precondition(alerts.count == 3 && live.pending?.id == "focus.a" && live.focus == nil)
    live.revoke(.focus)
    precondition(live.pending == nil && live.banner == nil)
    live.clear()
    print("✓ Alert coalescing, snooze, reattachment and account cleanup")
  }
}
