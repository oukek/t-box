import AppKit

@MainActor
func testLauncherInputs() async throws {
  let inputs = LauncherInputs()
  let item = LauncherItem(id: "action:notes:create", title: "新建备忘录", subtitle: "", target: .workspace("notes"),
    input: LauncherInput(name: "备忘录", search: true, prefix: nil))
  func request(_ text: String) -> LauncherRequest {
    LauncherRequest(id: item.id, term: text, search: true, symbolic: false)
  }
  typealias Reply = (Any?) -> Void
  var events = [String]()
  var replies: [String: Reply] = [:]
  inputs.call = { method, id, term, reply in
    events.append(method + ":" + term)
    replies[method + ":" + term] = reply
  }
  var results = [LauncherItem]()
  var hint = ""
  inputs.render = { results = $0; hint = $1 }
  inputs.present(request("old"), source: item)
  try await PluginTests.wait { replies["search:old"] != nil }
  inputs.present(request("partial"), source: item)
  inputs.present(request("new"), source: item)
  try await PluginTests.wait { replies["search:new"] != nil }
  precondition(!events.contains("search:partial"))
  let handle = UUID().uuidString
  replies["search:new"]?(["hits": [["handle":handle, "title":"新笔记"], ["handle":"invalid", "title":"无效"]]])
  replies["preview:new"]?(["detail":"新草稿"])
  replies["search:old"]?(["hits": [["handle":UUID().uuidString, "title":"失效笔记"]]])
  replies["preview:old"]?(["detail":"失效草稿"])
  precondition(results.map(\.title) == ["新笔记", "新建备忘录"])
  precondition(results.last?.subtitle == "新草稿")
  var success: Bool?
  inputs.open(handle) { success = $0 }
  replies["open:"]?(false)
  precondition(success == false && hint.contains("已失效") && results.count == 1)
  inputs.present(request("more"), source: item)
  inputs.cancel()
  try await Task.sleep(nanoseconds: 290_000_000)
  precondition(!events.contains("search:more") && events.last == "cancel:")
  inputs.present(request(String(repeating: "字", count: 1025)), source: item)
  precondition(results.isEmpty && hint.contains("1024"))
  var submissions = 0
  inputs.submitted = { submissions += 1 }
  inputs.present(LauncherRequest(id: "action:calc:calc", term: "12*3", search: false, symbolic: true), source: item)
  precondition(inputs.waitForPreview())
  replies["preview:12*3"]?(["copy":"36"])
  precondition(submissions == 1 && results.first?.title == "36")
  inputs.present(LauncherRequest(id: "action:calc:calc", term: "12*4", search: false, symbolic: true), source: item)
  precondition(inputs.waitForPreview())
  inputs.cancel()
  replies["preview:12*4"]?(["copy":"48"])
  precondition(submissions == 1 && results.isEmpty)
  print("Launcher scoped search, debounce, stale replies, invalid results and fast Return passed")
}

@MainActor
private final class WindowActionProbe: NSWindow {
  var actions = [String]()
  override func performDrag(with event: NSEvent) { actions.append("drag") }
  override func zoom(_ sender: Any?) { actions.append("zoom") }
}

@MainActor
func testWindowChrome() {
  let shell = NSView()
  let window = WindowActionProbe(contentRect: NSRect(x: 60, y: 90, width: 960, height: 600),
    styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
  window.isReleasedWhenClosed = false
  let root = window.contentView!
  root.addSubview(shell)
  let chrome = WindowChrome.install(on: window, content: shell, host: true)
  precondition(window.styleMask.contains(.fullSizeContentView) && window.titleVisibility == .hidden)
  for id in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] {
    precondition(window.standardWindowButton(id)?.isHidden == true)
  }
  precondition(root.bounds.height - shell.frame.height == 42)
  func hit(_ x: CGFloat) -> NSView? {
    guard let parent = root.superview else { return nil }
    return parent.hitTest(parent.convert(NSPoint(x: x, y: root.bounds.height - 22), from: root))
  }
  for width: CGFloat in [960, 730] {
    window.setContentSize(NSSize(width: width, height: 560))
    chrome.integrate(width: width, height: 44, start: 244, end: 406)
    root.layoutSubtreeIfNeeded()
    precondition(root.bounds == shell.frame && chrome.frame.height == 44)
    for x: CGFloat in [21, 42, 63] { precondition(hit(x) is NSButton) }
    precondition(hit(154) === shell && hit(380) === chrome && hit(510) === shell)
    window.actions.removeAll()
    for clicks in [1, 2] {
      let point = root.convert(NSPoint(x: 380, y: root.bounds.height - 22), to: nil)
      let mouse = NSEvent.mouseEvent(with: .leftMouseDown, location: point, modifierFlags: [],
        timestamp: 0, windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: clicks, pressure: 1)!
      hit(380)?.mouseDown(with: mouse)
    }
    precondition(window.actions == ["drag", "zoom"])
  }
  chrome.separate()
  root.layoutSubtreeIfNeeded()
  precondition(root.bounds.height - shell.frame.height == 42 && hit(120) === chrome)
  let material = WindowMaterial(.popover, outlined: true)
  material.apply(reduceTransparency: true, increaseContrast: true)
  precondition(material.subviews.first?.isHidden == false)
  material.apply(reduceTransparency: false, increaseContrast: false)
  precondition(material.subviews.first?.isHidden == true)
  // Full-screen Spaces reparent the old title bar into a separate window.
  // Clearing that strip must not hide the web view or an unrelated window.
  let strip = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 730, height: 32),
                       styleMask: .borderless, backing: .buffered, defer: false)
  strip.isReleasedWhenClosed = false
  WindowChrome.hideDetachedTitlebar(window, of: window)
  WindowChrome.hideDetachedTitlebar(strip, of: window)
  precondition(!window.ignoresMouseEvents && !root.isHidden && !strip.ignoresMouseEvents)
  window.addChildWindow(strip, ordered: .above)
  WindowChrome.hideDetachedTitlebar(strip, of: window)
  precondition(strip.ignoresMouseEvents && strip.contentView?.isHidden == true)
  precondition(!strip.hasShadow && !strip.isOpaque && strip.backgroundColor.alphaComponent == 0)
  precondition(!root.isHidden && !window.ignoresMouseEvents)
  window.removeChildWindow(strip)
  strip.close()
  window.close()
  print("Window chrome, full-screen strip, menu hit testing, responsive layout and reduced transparency passed")
}

@MainActor
func testApplicationPanel() {
  let session = ApplicationPanel()
  func request(_ text: String) -> LauncherRequest {
    LauncherRequest(id: "app:demo", term: text, search: false, symbolic: false)
  }
  func result(_ ticket: String) -> [String: Any] {
    ["ticket": ticket, "name": "测试应用", "panel": [
      "view": ["kind": "column", "children": [
        ["kind": "result", "text": "（2+3）", "value": "5", "action": "copy"],
        ["kind": "item", "text": "1+1", "value": "2", "action": "edit"]
      ]],
      "actions": [
        ["id": "copy", "type": "copy", "title": "复制", "value": "5"],
        ["id": "edit", "type": "fill", "title": "重编", "value": "1+1"],
      ],
      "primary": "copy", "alternate": "edit"
    ] as [String: Any]]
  }
  var replies = [String: (Any?) -> Void]()
  var copies = [String]()
  var actions = [String]()
  var filled = ""
  var closed = false
  session.fill = { filled = $0 }
  session.close = { _ in closed = true }
  session.copy = { copies.append($0); return copies.count > 1 }
  session.call = { method, id, term, reply in
    if method == "panelAction" {
      let data = try! JSONSerialization.jsonObject(with: Data(term.utf8)) as! [String: Any]
      let action = data["id"] as! String
      precondition((data["copied"] as? Bool) == (action == "copy"))
      actions.append(id + ":" + action)
      replies[id] = reply
    } else { replies[term] = reply }
  }
  session.present(request("2+"), name: "测试", implicit: true)
  session.present(request("2+3"), name: "测试", implicit: true)
  session.submit()
  replies["2+"]?(result("obsolete"))
  precondition(copies.isEmpty)
  replies["2+3"]?(result("current"))
  precondition(copies == ["5"] && actions.isEmpty && !session.error.isEmpty)
  session.submit()
  session.submit()
  precondition(copies == ["5", "5"] && actions == ["current:copy"])
  replies["current"]?(["type": "close"])
  precondition(closed)
  session.cancel()
  session.present(request("1+4"), name: "测试", implicit: true)
  replies["1+4"]?(result("next"))
  session.move(1)
  precondition(session.selected == "edit")
  session.submit()
  precondition(session.queueEdit(submit: true) { filled += "duplicate" })
  precondition(session.queueEdit { filled += "*2" })
  session.present(request("1+4"), name: "测试", implicit: true, force: true)
  replies["next"]?(["type": "fill", "text": "1+1"])
  precondition(filled == "1+1*2")
  session.present(request("3+2"), name: "测试", implicit: true)
  replies["3+2"]?(result("third"))
  session.submit(alternate: true)
  precondition(session.queueEdit { filled += "obsolete" })
  session.cancel()
  replies["third"]?(["type": "fill", "text": "obsolete"])
  precondition(actions.last == "third:edit" && filled == "1+1*2")
  var old = request("private")
  old.panelId = "original-window"
  var replacement = old
  replacement.panelId = "replacement-window"
  session.present(old, name: "测试", implicit: true)
  replies["private"]?(result("private-panel"))
  session.submit(alternate: true)
  precondition(session.queueEdit { filled += "stale" })
  session.present(replacement, name: "测试", implicit: true)
  replies["private-panel"]?(["type": "fill", "text": "stale"])
  precondition(filled == "1+1*2")
  session.present(request("4+1"), name: "测试", implicit: true)
  replies["4+1"]?(["ticket":"t", "name":"测试", "panel": ["view": ["kind":"html", "text":"page"]]])
  precondition(session.content == nil && !session.error.isEmpty)
  session.cancel()
  print("Application panel tickets, copy acknowledgment, history editing, delayed replies and HTML rejection passed")
}
