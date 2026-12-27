#if MAC_TOOLS_BRIDGE
import AppKit
import WebKit

/// A local page, served out of memory. Never load production data or connect
/// a live Ark session while testing the main-frame boundary.
private final class FixtureScheme: NSObject, WKURLSchemeHandler {
  func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
    let data = Data("<!doctype html><html><body>测试</body></html>".utf8)
    task.didReceive(URLResponse(url: task.request.url!, mimeType: "text/html", expectedContentLength: data.count, textEncodingName: "utf-8"))
    task.didReceive(data)
    task.didFinish()
  }
  func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {}
}

extension MacToolChecks {
  @MainActor static func bridge() async throws {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    config.setURLSchemeHandler(FixtureScheme(), forURLScheme: "tauri")
    let shell = WKWebView(frame: NSRect(x: 0, y: 0, width: 800, height: 580), configuration: config)
    let tools = MacToolsHub(performance: MacPerformance(reclaim: .init(maximum: 0, read: { memory(pressure: 2) })))
    let center = QuickCenter(shell, macTools: tools)
    let scope = UUID().uuidString
    defer {
      center.reset()
      config.userContentController.removeScriptMessageHandler(forName: "arkQuick", contentWorld: .page)
      shell.stopLoading()
    }
    func load(_ host: String) async throws {
      let url = URL(string: "tauri://" + host + "/index.html")!
      shell.load(URLRequest(url: url))
      try await until("Fixture failed to load") { shell.url == url && !shell.isLoading }
    }
    func invoke(_ code: String) async throws -> Any? {
      try await shell.callAsyncJavaScript("const call = input => window.webkit.messageHandlers.arkQuick.postMessage(input);\n" + code,
        arguments: ["scope": scope], in: nil, contentWorld: .page)
    }
    try await load("localhost")
    let now = Date()
    precondition(AutomaticUpdates.idle(visible: false, minimized: false, inactiveSince: nil))
    precondition(AutomaticUpdates.idle(visible: true, minimized: true, inactiveSince: nil))
    precondition(!AutomaticUpdates.idle(visible: true, minimized: false, inactiveSince: nil))
    precondition(AutomaticUpdates.idle(visible: true, minimized: false, inactiveSince: now.addingTimeInterval(-300), now: now))
    let verified = try await invoke("""
      window.pressureEvents = 0
      window.addEventListener("ark-memory-pressure", () => window.pressureEvents++)
      const owner = "test:" + scope
      const sync = {method: "sync", owner, scope, enabled: true, keys: {}, rows: [], additional: []}
      await call(sync)
      if ((await call({method:"automaticUpdates"})).enabled) return false
      if (!(await call({method:"automaticUpdates", enabled:true})).enabled) return false
      if (!(await call({method:"automaticUpdates"})).enabled) return false
      const rows = await call({method: "commands", scope})
      const launcher = rows.find(row => row.id === "launcher")
      if (launcher?.defaultKey !== "Ctrl+Space" || typeof launcher.systemUsesDefaultKey !== "boolean") return false
      if (await call({method:"keyboardSettings", scope:"stale"})) return false
      const tools = rows.filter(row => row.id.startsWith("machine:"))
      const monitor = tools.find(row => row.id === "machine:monitor")
      if (!monitor?.nativePanel?.find(item => item.metric === "network" && item.preferred)) return false
      if (tools.some(tool => "readings" in tool || "processes" in tool || "path" in tool)) return false
      const menuBar = {
        panels: [{id: monitor.id, name: monitor.title, appId:"@monitor"}],
        titles: [{appId:"@monitor", metric:"memory"}], selected:monitor.id, icon:true
      }
      await call({...sync, menuBar, rows: tools.map(tool => ({id:tool.id, title:tool.title, detail:"", shortcut:"", pinned:true}))})
      if (await call({method:"macTools", scope:"old"}) || await call({method:"macPermissions", scope:"old"})) return false
      if (!tools.some(tool => tool.id === "machine:permissions" && tool.nativeMenu)) return false
      for (const method of ["readProcesses", "releaseMemory", "trashItem", "finderRequest", "cutFiles", "archive", "extract", "image"]) {
        try { await call({method, scope}); return false } catch {}
      }
      return tools.length === 14 && tools.some(tool => tool.id === "machine:finder" && tool.nativeMenu) && await call({method:"macTools", scope})
      """)
    precondition(verified as? Bool == true)
    let main = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 800, height: 580), styleMask: [.titled], backing: .buffered, defer: false)
    main.contentView = shell
    precondition(!arkAllowAutomaticUpdate())
    tools.window?.orderOut(nil)
    precondition(arkAllowAutomaticUpdate())
    center.island.model.draftNote = ["note": "未保存"]
    precondition(!arkAllowAutomaticUpdate())
    center.island.model.draftNote = nil
    let disabled = try await invoke("return (await call({method:'automaticUpdates',enabled:false})).enabled")
    precondition(disabled as? Bool == false && !arkAllowAutomaticUpdate())
    tools.window?.orderFrontRegardless()
    let toolWindow = NSApp.windows.first { $0.title == "方舟 · Mac 工具" && $0.isVisible }
    precondition(toolWindow != nil)
    let unsolicited = try await invoke("return window.pressureEvents")
    precondition(unsolicited as? Int == 0)
    tools.performance.releaseMemory()
    tools.performance.releaseMemory()
    try await until("The explicit native operation did not complete") { !tools.performance.releasing }
    let trims = try await invoke("return window.pressureEvents")
    precondition(trims as? Int == 1 && tools.performance.message.contains("仅回收方舟缓存"))
    let displayed = try await invoke("return await call({method:'macPermissions', scope})")
    precondition(displayed as? Bool == true && tools.page == .permissions && tools.window === toolWindow)
    tools.review.areas = [.log]
    center.menu.openMonitorTool(.clean)
    precondition(tools.page == .clean && tools.window === toolWindow)
    guard case .cleanup(let areas) = tools.review.request, areas == [.log] else {
      preconditionFailure("Menu cleanup must start the configured review")
    }
    try await until("Read-only cleanup review") { tools.review.progress == nil }
    precondition(tools.review.report != nil && tools.review.sheet == nil)
    center.island.model.startCleanup?()
    precondition(tools.review.progress == nil && tools.review.report != nil)
    center.menu.openMonitorTool(.clean)
    precondition(tools.review.progress == nil && tools.review.report != nil && tools.review.sheet == nil)
    tools.review.reset()
    center.island.model.startCleanup?()
    guard case .cleanup(let islandAreas) = tools.review.request, islandAreas == [.log] else {
      preconditionFailure("Island cleanup must start the same configured review")
    }
    try await until("Island cleanup review") { tools.review.progress == nil }
    precondition(tools.review.report != nil && tools.review.sheet == nil)
    let switched = try await invoke("""
      const different = "00000000-0000-4000-8000-000000000001"
      await call({method:"sync", owner:"next:"+scope, scope:different, enabled:false, keys:{}, rows:[]})
      const stale = await call({method:"macTools", scope}) || await call({method:"macPermissions", scope})
      await call({method:"reset"})
      return !stale
      """)
    precondition(switched as? Bool == true && toolWindow?.isVisible == false)
    try await load("untrusted.invalid")
    let rejected = try await invoke("""
      try { await call({method:"sync", scope, keys:{}, rows:[]}); return false } catch { return true }
      """)
    precondition(rejected as? Bool == true)
    print("WebKit · trusted bridge, local fixture, descriptors, closed command list, single explicit trim event and account reset passed")
  }
}
#endif

