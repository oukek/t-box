import WebKit

#if os(macOS)
  import AppKit
  typealias View = NSView
  typealias Delegate = NSApplicationDelegate
#else
  import UIKit
  typealias View = UIView
  typealias Delegate = UIApplicationDelegate
#endif

// Debug executable only. The PID accessor must never ship in a client.
class Lab: NSObject, Delegate, WKNavigationDelegate, WKScriptMessageHandler {
  #if os(macOS)
    var window: NSWindow!
    func applicationDidFinishLaunching(_ note: Notification) {
      window = NSWindow(
        contentRect: CGRect(x: 60, y: 60, width: 960, height: 700),
        styleMask: [.titled, .closable], backing: .buffered, defer: false)
      window.contentView = root
      window.makeKeyAndOrderFront(nil)
      start()
    }
  #else
    var window: UIWindow?
    func application(
      _ app: UIApplication,
      didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool {
      window = UIWindow(frame: UIScreen.main.bounds)
      let controller = UIViewController()
      controller.view = root
      window?.rootViewController = controller
      window?.makeKeyAndVisible()
      start()
      return true
    }
  #endif
  let root = View()
  let overlay = View(frame: CGRect(x: 90, y: 100, width: 90, height: 60))
  var views = [Int: WKWebView]()
  var contexts = [Int: [String: Any]]()
  var dir: URL {
    FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("ark-lab")
  }
  func start() {
    try! FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    #if os(macOS)
      overlay.wantsLayer = true
      overlay.layer?.backgroundColor = NSColor.blue.cgColor
    #else
      overlay.backgroundColor = .blue
    #endif
    Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { [self] _ in
      let path = dir.appendingPathComponent("cmd")
      if let s = try? String(contentsOf: path, encoding: .utf8) {
        try? FileManager.default.removeItem(at: path)
        command(s)
      }
    }
  }
  func json(_ x: Any) -> String {
    String(
      data: try! JSONSerialization.data(withJSONObject: x, options: [.fragmentsAllowed]),
      encoding: .utf8)!
  }
  func output(_ name: String, _ value: Any) {
    try! json(value).write(to: dir.appendingPathComponent(name), atomically: true, encoding: .utf8)
  }
  func webViewWebContentProcessDidTerminate(_ view: WKWebView) {
    if let i = views.first(where: { $0.value === view })?.key { output("dead\(i)", true) }
  }
  func userContentController(
    _ controller: WKUserContentController, didReceive message: WKScriptMessage
  ) {
    guard let i = views.first(where: { $0.value === message.webView })?.key,
      let msg = message.body as? [String: Any], let type = msg["type"] as? String
    else { return }
    if type != "request" {
      if ["spinning", "ready"].contains(type) { output(type + String(i), true) }
      return
    }
    var data: Any = NSNull()
    if msg["method"] as? String == "runtime.context" { data = contexts[i]! }
    if msg["method"] as? String == "navigation.setRestorePoint",
      let args = msg["args"] as? [String: Any]
    {
      contexts[i]?.merge(args) { _, new in new }
      output("point\(i)", args)
    }
    let response: [String: Any] = ["type": "response", "id": msg["id"]!, "ok": true, "data": data]
    views[i]?.evaluateJavaScript("reply(\(json(response)))")
  }
  func create(_ i: Int) {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    let name = i % 2 == 1 ? "calculator" : "converter"
    if contexts[i] == nil {
      contexts[i] = [
        "appId": name, "subject": "lab", "sdkVersion": 1, "releaseId": "local", "generation": 1,
        "params": i % 2 == 1 ? ["kind": "basic"] : ["category": "mass"],
      ]
    }
    let path = Bundle.main.resourceURL!
    let code =
      "const context = " + json(contexts[i]!) + ";\n"
      + (try! String(contentsOf: path.appendingPathComponent("bridge.js"), encoding: .utf8))
    if i > 0 {
      config.userContentController.add(self, name: "lab")
      config.userContentController.addUserScript(
        WKUserScript(source: code, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }
    let view = WKWebView(frame: root.bounds, configuration: config)
    views[i] = view
    view.navigationDelegate = self
    if i > 0 {
      view.frame = CGRect(
        x: i % 2 == 1 ? 5 : 38, y: 70, width: min(360, root.bounds.width - 40),
        height: min(550, root.bounds.height - 90))
    }
    root.addSubview(view)
    let html =
      i == 0
      ? "<button onclick='this.textContent=++window.n'>Host</button><script>window.n=0;window.run=()=>{document.querySelector(\"button\").click();return n}</script>"
      : try! String(contentsOf: path.appendingPathComponent(name + ".html"), encoding: .utf8)
    view.loadHTMLString(
      html, baseURL: URL(string: "https://lab.invalid/#tbox-host=https%3A%2F%2Flab.invalid"))
  }
  func hit(_ x: CGFloat) -> Int {
    let p = CGPoint(x: x, y: 120)
    #if os(macOS)
      let target = root.hitTest(p)
    #else
      let target = root.hitTest(p, with: nil)
    #endif
    var node = target
    while let v = node {
      if v === overlay { return -2 }
      if let i = views.first(where: { $0.value === v })?.key { return i }
      node = v.superview
    }
    return -1
  }
  func command(_ text: String) {
    let parts = text.components(separatedBy: " ")
    let cmd = parts[0]
    let i = Int(parts[1])!
    switch cmd {
    case "add": create(i)
    case "drop": views.removeValue(forKey: i)?.removeFromSuperview()
    case "compose":
      let v = views[1]!
      var checks = [hit(120)]
      v.removeFromSuperview()
      root.addSubview(v)
      checks.append(hit(120))
      root.addSubview(overlay)
      checks += [hit(120), hit(70)]
      overlay.removeFromSuperview()
      v.frame.size.width = 220
      checks.append(hit(260))
      output("out", checks)
      return
    case "pids":
      output(
        "out",
        Dictionary(
          uniqueKeysWithValues: views.map {
            (String($0.key), $0.value.value(forKey: "_webProcessIdentifier")!)
          }))
      return
    default:
      views[i]?.evaluateJavaScript("run('\(cmd)')") { result, err in
        self.output(cmd == "loop" ? "loopDone" : "out", result ?? String(describing: err))
      }
      return
    }
    output("out", true)
  }
}
#if os(macOS)
  let app = NSApplication.shared
  let delegate = Lab()
  app.delegate = delegate
  app.run()
#else
  UIApplicationMain(CommandLine.argc, CommandLine.unsafeArgv, nil, NSStringFromClass(Lab.self))
#endif
