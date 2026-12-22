import WebKit

private final class IslandPageScheme: NSObject, WKURLSchemeHandler {
  func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
    let content = Data("<!doctype html><meta charset='utf-8'><title>面板回归</title>".utf8)
    task.didReceive(URLResponse(url: task.request.url!, mimeType: "text/html", expectedContentLength: content.count, textEncodingName: "utf-8"))
    task.didReceive(content)
    task.didFinish()
  }
  func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

extension IslandChecks {
  @MainActor static func until(_ message: String, _ condition: () -> Bool) async throws {
    let deadline = ProcessInfo.processInfo.systemUptime + 6
    while !condition() {
      if ProcessInfo.processInfo.systemUptime > deadline {
        throw NSError(domain: message, code: 1)
      }
      try await wait(20)
    }
  }
  /// Run the same Swift ↔ WKWebView bridge used by the signed client. Only API responses
  /// and the user's choice of file/URL are substituted, never the app panel renderers.
  @MainActor static func bridge(_ root: URL, _ output: URL) async throws {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    config.setURLSchemeHandler(IslandPageScheme(), forURLScheme: "tauri")
    let shell = WKWebView(frame: NSRect(x: 0, y: 0, width: 800, height: 580), configuration: config)
    let tools = MacToolsHub(finder: FinderController(mailbox: nil, board: .withUniqueName(), executable: nil))
    let center = QuickCenter(shell, macTools: tools)
    let controller = center.island
    let model = controller.model
    defer {
      center.reset()
      config.userContentController.removeScriptMessageHandler(forName: "arkQuick", contentWorld: .page)
      shell.stopLoading()
    }
    let scope = UUID().uuidString
    let other = UUID().uuidString
    let url = URL(string: "tauri://localhost/index.html")!
    shell.load(URLRequest(url: url))
    try await until("WebKit test page load") { shell.url == url && !shell.isLoading }
    let code = try String(contentsOf: root.appendingPathComponent("bridge.js"), encoding: .utf8)
    _ = try await shell.evaluateJavaScript(code + "\n;true")
    func invoke(_ source: String) async throws -> Any? {
      try await shell.callAsyncJavaScript("const call = data => window.webkit.messageHandlers.arkQuick.postMessage(data);\n" + source,
        arguments: ["scope": scope, "other": other], in: nil, contentWorld: .page)
    }
    let advertised = try await invoke("""
      await window.setup(scope)
      const list = await call({method:'commands', scope})
      if (await call({method:'islandSettings', scope:other})) throw Error('stale account')
      return list.filter(x => x.id.startsWith('island')).length
      """)
    precondition(advertised as? Int == (controller.supported ? 2 : 0))
    guard controller.supported && model.available else {
      print("• Native WebKit suppression verified, no available camera cutout on this display")
      return
    }
    let editing = try await invoke("return await call({method: 'islandSettings', scope})")
    precondition(editing as? Bool == true && model.page == .edit)
    let draw = "action:fiction:draw"
    precondition(model.shortcutCatalog.contains { $0.id == draw && $0.title == "随手画" })
    model.editor.draft.shortcuts.append(draw)
    model.save(model.editor.draft)
    model.activate(draw)
    let command = try await invoke("return window.command")
    precondition(command as? String == draw && model.page == .rest)
    controller.toggle()
    try await until("Four embedded renderers") {
      model.sessions.slots.count == 5 && model.sessions.slots.values.allSatisfy { !$0.session.busy }
    }
    if model.sessions.slots.values.contains(where: { $0.session.content == nil }) {
      let error = try await invoke("return window.lastError || 'unexpected empty result'")
      throw NSError(domain: "WebKit render: " + String(describing: error), code: 2)
    }
    let todo = model.session("column.1.second")!
    let calendar = model.session("column.1.first")!
    todo.invoke("toggle-0")
    try await until("To-do completion") { todo.content?.actions?.contains { $0.id == "undo" } == true }
    try await wait(320)
    try capture(try panel(), output, "undo")
    todo.invoke("undo")
    try await until("To-do undo") { !todo.busy }
    precondition(todo.error.isEmpty && todo.content?.actions?.contains { $0.id == "undo" } == false)
    precondition(calendar === model.session("column.1.first") && calendar.activity?.action == "join")
    model.activate("compose")
    let form = model.session("detail")!
    try await until("Quick note field") { form.fields["note"] != nil }
    form.fields["note"] = "样张校对\n调整扉页颜色"
    form.submit()
    precondition(form.busy)
    controller.close()
    precondition(model.draftNote?["note"] == "样张校对\n调整扉页颜色")
    model.activate("compose")
    let reopened = model.session("detail")!
    try await until("Draft while save was pending") { reopened.fields["note"] == "样张校对\n调整扉页颜色" }
    reopened.submit()
    try await until("Quick note save") { reopened.content?.actions?.contains { $0.id == "new-note" } == true }
    precondition(model.draftNote == nil)
    model.activate("provider.renamed-2")
    let note = model.session("detail")!
    try await until("Reading list") { !note.busy }
    guard let read = note.content?.actions?.first(where: { $0.id.hasPrefix("read-") }) else { throw NSError(domain: "Missing note", code: 3) }
    note.invoke(read.id)
    try await until("Read note") { note.content?.actions?.contains { $0.id == "back" } == true }
    try await wait(305)
    try capture(try panel(), output, "read")
    _ = try await invoke("await window.setup(scope, 2)")
    precondition(note.request == nil && note.content == nil && model.page == .home && model.sessions.provider(.focus) == nil)
    precondition(!model.shortcutCatalog.contains { $0.id == draw })
    model.activate(draw)
    precondition(model.page == .home)
    let job = try await invoke("""
      const data = {method:'islandLive', scope, unread:3, tasks:[{id:'down-1', kind:'download', title:'下载画册', stage:'下载中', progress:61, status:'running', retry:false}]}
      await call({...data, messages:[{id:'notice-1', title:'样张已更新', actions:['查看画册']}]})
      return await call({...data, scope:other, unread:88})
      """)
    precondition(job as? Bool == false && model.activities.live.unread == 3 && model.activities.live.tasks.first?.progress == 61)
    precondition(model.resolvedColumns.first == "jobs")
    model.activate("inbox")
    try await wait(310)
    try capture(try panel(), output, "inbox")
    model.perform("message-0", id: "notice-1")
    try await until("Native notification action") { !model.transaction && model.page == .rest }
    let action = try await invoke("return window.action") as? [String: String]
    precondition(action == ["id": "notice-1", "term": "message-0"])
    model.activate("today")
    let event = model.session("detail")!
    try await until("Calendar join") { !event.busy }
    var followed = [URL]()
    model.sessions.external = { url in followed.append(url); return true }
    event.invoke("join")
    try await until("Explicit conference click") { followed.count == 1 && model.page == .rest }
    precondition(followed.first?.host == "meet.google.com")
    let live = model.session("live.schedule")!
    try await until("Live meeting ready") { live.activity?.action == "join" }
    let meeting = live.activity!
    let alert = IslandAlert(id: "meeting." + meeting.id, title: meeting.title, detail: "", icon: "calendar", destination: "today")
    model.handle(alert, primary: true)
    try await until("Renew consumed activity ticket") {
      followed.count == 2 && live.request == nil && model.session("live.schedule")?.activity?.action == "join"
    }
    precondition(model.session("live.schedule")?.busy == false)
    _ = try await invoke("await window.setup(other, 0)")
    precondition(model.sessions.slots.isEmpty && model.activities.live == .empty && event.content == nil)
    let stale = try await invoke("return await call({method:'islandSettings', scope})")
    precondition(stale as? Bool == false)
    print("✓ WKWebView native bridge, registered commands, notification, scoped tasks, toggle/undo, note save/read, meeting reentry, revocation and account rotation")
  }
}
