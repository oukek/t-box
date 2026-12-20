import AppKit
import WebKit

@main
struct PluginTests {
  @MainActor static func main() async throws {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    try await testLauncherInputs()
    testApplicationPanel()
    testWindowChrome()
    testQuickDocuments()
    let work = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
    try await testMenuPanels(work.appendingPathComponent("menu-fixture.json"))
    let worker = URL(fileURLWithPath: CommandLine.arguments[2])
    let examples = URL(fileURLWithPath: CommandLine.arguments[3], isDirectory: true)
    let suite = "cn.tboxos.launcher.tests." + UUID().uuidString
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let library = PluginLibrary(base: work, defaults: defaults)
    library.select(owner: "test:A")
    let sample = PluginPackage.example
    try testLayoutLimits()
    library.reservedKeyword = { $0 == sample.manifest.keyword }
    precondition((try? library.install(sample, grants: [])) == nil)
    library.reservedKeyword = nil
    try library.install(sample, grants: [])
    var preview = library.plugin(sample.id)!
    precondition(preview.previewOnSelect)
    preview.previewOverride = false
    try library.save(preview)
    try library.install(sample, grants: [])
    library.select(owner: "test:A")
    precondition(library.plugin(sample.id)?.previewOnSelect == false)
    preview.previewOverride = nil
    try library.save(preview)
    try await testClipboard(library, defaults: defaults)
    library.select(owner: "test:A")
    try await testSearchComposition(library)
    library.select(owner: "test:A")
    try sample.export(to: work.appendingPathComponent("export"))
    let copy = try PluginPackage.read(work.appendingPathComponent("export"))
    precondition(copy.code == sample.code)
    let source = work.appendingPathComponent("export/main.js")
    try FileManager.default.removeItem(at: source)
    try FileManager.default.createSymbolicLink(at: source, withDestinationURL: examples.appendingPathComponent("text-kit/main.js"))
    precondition((try? PluginPackage.read(work.appendingPathComponent("export"))) == nil)
    library.select(owner: "test:B")
    precondition(library.plugins.isEmpty)
    library.select(owner: "test:A")
    precondition(library.plugins.count == 1)
    let runner = PluginRunner(executable: worker)
    let first = PluginSession(library.plugin(sample.id)!, query: "hello", library: library, runner: runner)
    first.start()
    try await wait { !first.busy }
    precondition(first.output?.actions?.first?.value == "HELLO", first.error)
    first.invoke("copy")
    precondition(first.error.contains("未授权") && first.missingPermission == .clipboard)
    precondition(first.footerActions.map(\.id) == ["copy"])
    first.cancel()
    let longQuery = String(repeating: "方🍎a", count: 1025)
    let large = PluginSession(library.plugin(sample.id)!, query: longQuery, library: library, runner: runner)
    large.start()
    try await wait { !large.busy }
    precondition(large.output?.actions?.first?.value == longQuery.uppercased(), large.error)
    large.cancel()
    let text = try PluginPackage.read(examples.appendingPathComponent("text-kit"))
    try library.install(text, grants: [.storage])
    let second = PluginSession(library.plugin(text.id)!, query: "a b", library: library, runner: runner)
    second.start()
    try await wait { !second.busy }
    precondition(second.fields["text"] == "a b", second.error)
    second.fields["text"] = "changed"
    second.invoke("upper")
    try await wait { !second.busy }
    precondition(second.output?.actions?.first?.value == "CHANGED", second.error)
    precondition(library.storage(text.id)["mode"] == "upper")
    second.invoke("read")
    precondition(second.error.contains("未授权"))
    second.cancel()
    let card = try PluginPackage.read(examples.appendingPathComponent("web-card"))
    try library.install(card, grants: [])
    let web = PluginSession(library.plugin(card.id)!, query: "<img src=x>", library: library, runner: runner)
    web.start()
    try await wait { !web.busy }
    precondition(web.page.contains("&lt;img src=x&gt;") && !web.page.contains("<img src=x>"))
    web.invoke("switch")
    try await wait { !web.busy }
    precondition(web.page.contains("card green"))
    web.cancel()
    let pythonFolder = work.appendingPathComponent("python/plugin")
    if FileManager.default.fileExists(atPath: pythonFolder.path) {
      let tags = try PluginPackage.read(pythonFolder)
      try library.install(tags, grants: [])
      let python = PluginSession(library.plugin(tags.id)!, query: "方舟  日历,方舟，备忘录", library: library, runner: runner)
      python.start()
      try await wait { !python.busy }
      precondition(python.actions.first?.value == "方舟、日历、备忘录", python.error)
      python.invoke("toggle")
      try await wait { !python.busy }
      precondition(python.actions.first?.value == "方舟\n日历\n备忘录", python.error)
      python.submit()
      precondition(python.missingPermission == .clipboard)
      python.cancel()
      print("Compiled Python example, callback and clipboard permission passed")
    }
    if CommandLine.arguments.count >= 5 {
      let count = try PluginPackage.read(URL(fileURLWithPath: CommandLine.arguments[4], isDirectory: true))
      try library.install(count, grants: [])
      let wasm = PluginSession(library.plugin(count.id)!, query: "abc方舟", library: library, runner: runner)
      wasm.start()
      wasm.submit()
      try await wait { !wasm.busy }
      precondition(wasm.actions.first?.value == "5" && wasm.missingPermission == .clipboard, wasm.error)
      wasm.cancel()
      print("Built Rust/Wasm sample and early Return passed")
    }
    try await testDevelopment(worker: worker, work: work, sample: text, defaults: defaults)
    try await testNetworkAndScope(library, runner)
    let loop = PluginPackage(manifest: sample.manifest, code: Data("export function search(){for(;;){}}".utf8), html: nil)
    try library.install(loop, grants: [])
    let interrupted = PluginSession(library.plugin(sample.id)!, query: "", library: library, runner: runner)
    library.changed = { interrupted.cancel() }
    interrupted.start()
    try await Task.sleep(nanoseconds: 170_000_000)
    var disabled = library.plugin(sample.id)!
    disabled.enabled = false
    try library.save(disabled)
    try await Task.sleep(nanoseconds: 450_000_000)
    precondition(interrupted.output == nil && interrupted.error.isEmpty)
    try library.uninstall(sample.id)
    try library.uninstall(text.id)
    precondition(library.storage(text.id).isEmpty)
    try library.install(text, grants: [.storage])
    precondition(library.storage(text.id).isEmpty)
    let safe = ["api.example.com"]
    precondition(PluginNetwork.allowed("https://api.example.com/path", domains: safe) != nil)
    for invalid in ["http://api.example.com/x", "https://api.example.com.evil.invalid", "https://api.example.com@other.invalid", "https://api.example.com:5000"] {
      precondition(PluginNetwork.allowed(invalid, domains: safe) == nil)
    }
    try testTamper(folder: work, defaults: defaults, library: library, id: card.id)
    print("Plugin installation, updates, storage, permissions, cancellation and account isolation passed")
  }

  @MainActor static func testLayoutLimits() throws {
    func valid(_ view: [String: Any], actions: [[String: String]] = []) throws -> Bool {
      let data = try JSONSerialization.data(withJSONObject: ["view": view, "actions": actions])
      let output = try JSONDecoder().decode(PluginOutput.self, from: data)
      return (try? output.validatedFields(allowed: [])) != nil
    }
    let field: [String: Any] = ["kind": "field", "id": "note", "value": "内容"]
    let single = try valid(field)
    let duplicate = try valid(["kind": "row", "children": [field, field]])
    let nested = try valid(["kind": "text", "children": [field]])
    let oversized = try valid(["kind": "field", "id": "note", "value": String(repeating: "文", count: 3000)])
    let extra = try valid(["kind": "column", "children": Array(repeating: ["kind": "text"], count: 100)])
    precondition(single && !duplicate && !nested && !oversized && !extra)
    let actions = (1...31).map { ["id": "day-\($0)", "title": "选择", "type": "callback"] }
    let cells: [[String: Any]] = actions.map { ["kind": "button", "text": "日期", "action": $0["id"]!, "marked": true, "detail": "元旦"] }
    let grid: [String: Any] = ["kind": "grid", "columns": 7, "children": cells]
    let clock = ["kind": "clock", "text": "上海", "zone": "Asia/Shanghai", "style": "title"]
    let validMonth = try valid(["kind": "column", "children": [grid, clock]], actions: actions)
    let invalidFooter = try valid(clock, actions: actions)
    let badClock = try valid(["kind": "clock", "text": "上海", "zone": "Bad/Zone"])
    let tooMany = try valid(["kind": "column", "children": Array(repeating: clock, count: 9)])
    let nestedField = try valid(["kind": "grid", "columns": 2, "children": [field]])
    precondition(validMonth && !invalidFooter && !badClock && !tooMany && !nestedField)
    let template = PluginPage.template("🍎{{name}}/{{missing}}/{{name}}", state: ["name": "<{{missing}}>"])
    precondition(template == "🍎&lt;{{missing}}&gt;//&lt;{{missing}}&gt;")
    precondition(PluginPage.template(String(repeating: "{{q}}", count: 100),
      state: ["q": String(repeating: "文", count: 500)]) == "页面内容过大")
  }

  @MainActor static func testNetworkAndScope(_ library: PluginLibrary, _ runner: PluginRunner) async throws {
    let manifest = PluginManifest(id: "ark.test.http", name: "网络测试", version: "1.0.0", runtime: .javascript,
      entry: "main.js", keyword: "query", permissions: [.network], domains: ["api.example.com"])
    let test = PluginPackage(manifest: manifest, code: Data("""
      export function search() {
        return {view: ark.text('test'), actions:[{id:'get',title:'查询',type:'get',value:'https://api.example.com/test'}]}
      }
      """.utf8), html: nil)
    try library.install(test, grants: [.network])
    let session = PluginSession(library.plugin(test.id)!, query: "x", library: library, runner: runner)
    session.start()
    try await wait { !session.busy }
    session.submit()
    precondition(session.networkRequest?.url.host == "api.example.com" && !session.busy)
    session.decideNetwork(allow: false)
    precondition(session.networkRequest == nil && !session.busy)
    library.select(owner: "test:B")
    try library.install(test, grants: [.network])
    session.submit()
    precondition(session.networkRequest == nil)
    library.select(owner: "test:A")
    session.cancel()
  }

  @MainActor static func testTamper(folder: URL, defaults: UserDefaults, library: PluginLibrary, id: String) throws {
    let account = PluginLibrary.digest(Data("test:A".utf8))
    let path = folder.appendingPathComponent(account).appendingPathComponent(id + ".plugin")
    try Data("{}".utf8).write(to: path)
    library.select(owner: nil)
    library.select(owner: "test:A")
    precondition(library.plugin(id) == nil && !library.notice.isEmpty)
  }

  @MainActor static func wait(file: StaticString = #fileID, line: UInt = #line, _ condition: () -> Bool) async throws {
    for _ in 0..<150 {
      if condition() { return }
      try await Task.sleep(nanoseconds: 30_000_000)
    }
    fatalError("Timed out waiting for plugin", file: file, line: line)
  }
}

extension PluginTests {
  @MainActor
  static func testDevelopment(worker: URL, work: URL, sample: PluginPackage, defaults: UserDefaults) async throws {
    let fm = FileManager.default
    let base = work.appendingPathComponent("development")
    let target = base.appendingPathComponent("target")
    let folder = target.appendingPathComponent("plugin")
    try fm.createDirectory(at: target, withIntermediateDirectories: true)
    try sample.export(to: folder)
    let source = folder.appendingPathComponent(sample.manifest.entry)
    let manifest = folder.appendingPathComponent("plugin.json")
    let building = target.appendingPathComponent(".ark-building")
    let problem = target.appendingPathComponent(".ark-build-error")
    func mark() throws {
      try Data(UUID().uuidString.utf8).write(to: folder.appendingPathComponent(".ark-reload"), options: .atomic)
    }
    try mark()
    let library = PluginLibrary(base: base.appendingPathComponent("installed"), defaults: defaults)
    let plugins = LauncherPlugins(runner: PluginRunner(executable: worker), library: library)
    let window = NSWindow()
    window.isReleasedWhenClosed = false
    defer { window.close() }
    plugins.select(owner: "dev:A")
    try library.install(sample, grants: [.storage, .file])
    try library.store(["mode": "trim"], for: sample.id)
    let manager = plugins.manager
    manager.inspect(sample, directory: folder)
    guard case .approval(let review)? = manager.panel else { fatalError("missing development review") }
    try manager.confirm(review, grants: [.storage, .network])
    guard let dev = library.development else { fatalError("missing development session") }
    precondition(dev.plugin.granted == [.storage] && dev.preferences.isEmpty)
    precondition(plugins.available.count == 1 && plugins.availablePlugin(sample.id) == nil)
    precondition(plugins.availablePlugin(dev.launchID)?.id == sample.id)
    precondition(plugins.commands.count == 1 && plugins.commands.first?["disabled"] as? Bool == true)
    precondition(plugins.handle("txt apple", window: window))
    try await wait { plugins.session?.output != nil }
    plugins.session?.invoke("upper")
    try await wait { dev.preferences["mode"] == "upper" }
    precondition(dev.run?.action == "upper" && dev.run?.trace?.output.contains("APPLE") == true)
    precondition(library.storage(sample.id)["mode"] == "trim" && library.diagnostics[sample.id] == nil)
    let original = plugins.session
    let live = Data("""
      export function search(query, ctx) {
        console.log('query', query)
        return {view: ark.text('fresh ' + query + ' ' + (ctx.storage.mode || 'empty'))}
      }
      export function onAction() { throw new Error('Do not replay actions') }
      """.utf8)
    try Data("writing".utf8).write(to: building)
    try live.write(to: source, options: .atomic)
    try await Task.sleep(nanoseconds: 680_000_000)
    precondition(plugins.session === original && dev.buildError == nil)
    try mark()
    try fm.removeItem(at: building)
    try await wait { plugins.session?.output?.view.text == "fresh apple upper" }
    precondition(original?.output == nil && dev.run?.action == "search" && dev.run?.trace?.logs.contains("apple") == true)
    precondition(dev.run?.input.contains("apple") == true && dev.run?.input.contains("upper") == false)
    manager.inspect(dev.plugin.package, editing: true, directory: folder)
    guard case .approval(let permissions)? = manager.panel else { fatalError("missing temporary grants") }
    try manager.confirm(permissions, grants: [])
    precondition(dev.run == nil && dev.preferences.isEmpty && dev.plugin.granted.isEmpty)
    try await wait { plugins.session?.output?.view.text == "fresh apple empty" }
    precondition(library.plugin(sample.id)?.granted == [.file, .storage])
    try Data("test compile error".utf8).write(to: problem, options: .atomic)
    try await wait { dev.buildError?.contains("test compile error") == true }
    precondition(plugins.session?.output == nil && dev.run == nil && plugins.session?.error.isEmpty == false)
    try mark()
    try fm.removeItem(at: problem)
    try await wait { plugins.session?.output?.view.text == "fresh apple empty" }
    try Data("export function search(){console.error('broken');throw new Error('debug code')}".utf8).write(to: source, options: .atomic)
    try mark()
    try await wait { dev.run?.trace?.detail.contains("debug code") == true }
    precondition(dev.run?.trace?.logs.contains("broken") == true && plugins.session?.error.contains("debug code") == false)
    try Data("export function search(){return {view:{kind:'unknown'}}}".utf8).write(to: source, options: .atomic)
    try mark()
    try await wait { dev.run?.trace?.output.contains("unknown") == true }
    precondition(dev.run?.issue.isEmpty == false)
    let encoder = JSONEncoder()
    var expanded = sample.manifest
    expanded.permissions = [.network]
    expanded.domains = ["api.example.com"]
    try encoder.encode(expanded).write(to: manifest, options: .atomic)
    try mark()
    try await wait { dev.buildError?.contains("权限已更改") == true }
    precondition(plugins.session?.output == nil && dev.plugin.manifest == sample.manifest)
    try live.write(to: source, options: .atomic)
    try encoder.encode(sample.manifest).write(to: manifest, options: .atomic)
    try mark()
    try await wait { plugins.session?.output?.view.text == "fresh apple empty" }
    dev.clearConsole()
    precondition(dev.run == nil)
    library.stopDevelopment()
    precondition(dev.stopped && plugins.session == nil && library.development == nil)
    precondition(plugins.availablePlugin(sample.id)?.package == sample && library.storage(sample.id)["mode"] == "trim")
    let loose = base.appendingPathComponent("loose")
    try sample.export(to: loose)
    try library.startDevelopment(sample, at: loose, grants: [.storage])
    guard let other = library.development else { fatalError("missing loose development session") }
    try other.store(["mode": "temp"])
    precondition(plugins.handle("txt banana", window: window))
    try live.write(to: loose.appendingPathComponent(sample.manifest.entry), options: .atomic)
    try await wait { plugins.session?.output?.view.text == "fresh banana temp" }
    plugins.select(owner: "dev:B")
    precondition(plugins.session == nil && library.development == nil && library.plugins.isEmpty)
    precondition(other.stopped && other.run == nil && other.preferences.isEmpty && other.plugin.granted.isEmpty)
    precondition((try? manager.confirm(permissions, grants: [.storage])) == nil)
    plugins.select(owner: "dev:A")
    precondition(library.development == nil && library.storage(sample.id)["mode"] == "trim")
    let nine = PluginManifest(id: "test.dev", name: "dev", version: "1.9.200", runtime: .javascript, entry: "main.js", keyword: "dev")
    let ten = PluginManifest(id: "test.dev", name: "dev", version: "1.10.0", runtime: .javascript, entry: "main.js", keyword: "dev")
    precondition(ten.comparedVersion(to: nine) == .orderedDescending && nine.comparedVersion(to: ten) == .orderedAscending)
    precondition(nine.comparedVersion(to: nine) == .orderedSame)
    print("Development install isolation, grants, hot reload, console, failure recovery, account cleanup and numeric updates passed")
  }
}
