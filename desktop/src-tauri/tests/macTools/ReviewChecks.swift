import AppKit

extension MacToolChecks {
  static func record(_ object: [String: Any], to url: URL) throws {
    let data = try PropertyListSerialization.data(fromPropertyList: object, format: .xml, options: 0)
    try write(String(decoding: data, as: UTF8.self), url)
  }

  static func mockApp(_ folder: URL, id: String) throws -> URL {
    let url = folder.appendingPathComponent("Example.app", isDirectory: true)
    try record(["CFBundleIdentifier": id, "CFBundlePackageType": "APPL", "CFBundleName": "Example",
      "CFBundleShortVersionString": "1.2"], to: url.appendingPathComponent("Contents/Info.plist"))
    return url
  }

  static func policies() throws {
    let root = try fixture()
    let fm = FileManager.default
    defer { try? fm.removeItem(at: root) }
    let shared = root.appendingPathComponent("Local")
    let library = root.appendingPathComponent("Library")
    let chrome = library.appendingPathComponent("Application Support/Google/Chrome/Default")
    for path in ["History", "History-wal", "Login Data", "Web Data", "Network/Cookies", "Local Storage/data"] {
      try write("synthetic", chrome.appendingPathComponent(path))
    }
    try write("bookmarks", library.appendingPathComponent("Application Support/Firefox/Profiles/xx.default/places.sqlite"))
    let browsers = MacBrowserRules(home: root, running: [])
    let scanned = try browsers.scan(job: MacScanJob())
    precondition(Set(scanned.items.map(\.name)) == ["Cookies", "Local Storage"])
    precondition(scanned.items.allSatisfy { $0.cautious && !$0.suggested })
    let cookie = scanned.items.first { $0.name == "Cookies" }!
    try write("journal", URL(fileURLWithPath: cookie.id + "-shm"))
    let refused = MacTrash.commit(scanned, selected: [cookie.id], job: MacScanJob(),
      running: { [] }, move: { _ in preconditionFailure("Active SQLite journal must be protected") })
    precondition(refused.failures.count == 1 && refused.moved.isEmpty)
    let cache = library.appendingPathComponent("Caches/org.example.Cache")
    let archive = library.appendingPathComponent("Developer/Xcode/Archives/2026")
    let derived = library.appendingPathComponent("Developer/Xcode/DerivedData/Sample")
    let chat = library.appendingPathComponent("Containers/com.tencent.xinWeChat/Data/Library/Caches")
    try write("a", cache.appendingPathComponent("file"))
    try write("a", archive.appendingPathComponent("file"))
    try write("a", derived.appendingPathComponent("file"))
    try write("a", chat.appendingPathComponent("data"))
    try write("private", library.appendingPathComponent("Containers/com.tencent.xinWeChat/Data/Documents/private"))
    try write("app", root.appendingPathComponent("Downloads/file.dmg"))
    try write("doc", root.appendingPathComponent("Downloads/document.pdf"))
    try fm.createSymbolicLink(at: library.appendingPathComponent("Caches/not.safe"), withDestinationURL: root)
    let cleanup = MacCleanupRules(home: root, shared: shared, running: ["org.example.Cache"])
    let report = try cleanup.scan(Set(MacCleanupArea.allCases).subtracting([.otherDownloads]), job: MacScanJob())
    let found = Set(report.items.map(\.id))
    precondition(found.contains(cache.path) && found.contains(chat.path))
    precondition(found.contains(derived.path) && found.contains(archive.path))
    precondition(report.items.filter(\.suggested).map(\.id) == [derived.path])
    precondition(!found.contains { $0.contains("private") || $0.hasSuffix(".pdf") || $0.contains("not.safe") })
    let personal = try cleanup.scan([.otherDownloads], job: MacScanJob())
    precondition(personal.items.map(\.name) == ["document.pdf"] && personal.items[0].cautious)
    let apps = root.appendingPathComponent("Applications")
    let bundle = "com.example.Test"
    let application = try mockApp(apps, id: bundle)
    let rules = MacUninstallRules(home: root, roots: [apps], shared: shared)
    let list = try rules.list(job: MacScanJob())
    precondition(list.count == 1 && list.first?.bundle == bundle && list.first?.version == "1.2")
    try write("only", library.appendingPathComponent("Application Support/" + bundle + "/database"))
    try write("other", library.appendingPathComponent("Application Support/" + bundle + ".Other/database"))
    let items = try rules.scan(list, job: MacScanJob())
    precondition(items.items.count == 2 && items.items.filter(\.suggested).map(\.id) == [application.path])
    precondition(items.items.last?.cautious == true)
    for unsafe in ["a", "a..b", "../test", "a.b\n", "com.apple.Safari", "cn.tboxos.desktop", "-a.b"] {
      precondition(!MacInstalledApp.allowedID(unsafe))
    }
    let agents = library.appendingPathComponent("LaunchAgents")
    try record(["Label": bundle], to: agents.appendingPathComponent(bundle + ".plist"))
    try record(["Label": "com.apple.fail"], to: agents.appendingPathComponent("test.plist"))
    try record(["Label": "local.system"], to: shared.appendingPathComponent("LaunchDaemons/another.plist"))
    let overrides = try MacStartupItem.overrides(Data("disabled services = {\n \"\(bundle)\" => disabled\n \"other\" => false\n}".utf8))
    precondition(overrides[bundle] == true && overrides["other"] == false)
    let startup = try MacStartupItem.list(home: root, shared: shared, overrides: overrides)
    precondition(startup.count == 2 && startup[0].enabled == false && startup[0].userAgent)
    precondition(!startup[1].userAgent && startup[1].enabled == nil)
    for n in 1...2 {
      try record(["Label": "test.service.\(n)", "AssociatedBundleIdentifiers": [bundle],
                  "ProgramArguments": ["/Applications/Example.app/Contents/MacOS/tool"]],
                 to: agents.appendingPathComponent("agent-\(n).plist"))
    }
    let mixed = try MacStartupItem.list(home: root, shared: shared, overrides: ["test.service.1": true])
    let groups = MacStartupItem.groups(mixed, matching: "service.1")
    precondition(groups.count == 1 && groups[0].entries.count == 2 && groups[0].title == "Example" && groups[0].state == "部分允许")
    precondition(MacSystemQuery.login(label: "abc/def", enabled: false).config == nil)
    precondition(MacSystemQuery.login(label: "com.apple.agent", enabled: true).config == nil)
    let trash = root.appendingPathComponent(".Trash")
    try write("old", trash.appendingPathComponent("a"))
    let initial = try MacTrashChange.inspect(trash, previous: nil, limit: .always, residual: true)
    precondition(!initial.remind && initial.apps.isEmpty)
    try fm.moveItem(at: application, to: trash.appendingPathComponent("Example.app"))
    let changed = try MacTrashChange.inspect(trash, previous: initial.identities, limit: .always, residual: true)
    precondition(changed.apps.count == 1 && changed.remind)
    let leftovers = try rules.scan(changed.apps, residual: true, job: MacScanJob())
    precondition(Set(leftovers.items.map(\.name)) == [bundle, bundle + ".plist"] && leftovers.items.allSatisfy(\.cautious))
    try fm.moveItem(at: changed.apps[0].url, to: application)
    let failed = MacTrash.commit(leftovers, selected: Set(leftovers.items.map(\.id)), job: MacScanJob(),
      running: { [] }, move: { _ in preconditionFailure("Restored application must retain its files") })
    precondition(failed.moved.isEmpty && failed.failures.count == 2)
    let same = try MacTrashChange.inspect(trash, previous: changed.identities, limit: .always, residual: true)
    precondition(same.apps.isEmpty && !same.remind)
    let threshold = try MacTrashChange.inspect(trash, previous: initial.identities, limit: .small, residual: false)
    precondition(threshold.apps.isEmpty && !threshold.remind && threshold.bytes < 500_000_000)
    print("Policies · browser metadata and journals, chat, Xcode, uninstall, startup and Trash baselines passed")
  }
}

