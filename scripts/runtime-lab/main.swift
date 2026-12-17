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

// Test shell. Only the bundled host document receives the control handler.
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
  let shell = WKWebView()
  lazy var children = RuntimeWebViews(
    load: { context in
      guard let name = context["appId"] as? String, ["calculator", "converter"].contains(name)
      else { return nil }
      return try? String(
        contentsOf: Bundle.main.resourceURL!.appendingPathComponent(name + ".html"), encoding: .utf8
      )
    },
    attach: { [weak self] view in
      guard let self else { return }
      view.frame = self.root.bounds
      self.root.addSubview(view)
    },
    receive: { [weak self] id, data, lost in
      self?.shell.callAsyncJavaScript(
        "window.deliver(key, body, lost)",
        arguments: ["key": id, "body": data ?? [:], "lost": lost], in: nil, in: .page
      ) { result in
        if case .failure(let error) = result { print(error) }
      }
    })
  func start() {
    shell.frame = root.bounds
    root.addSubview(shell)
    shell.configuration.userContentController.add(self, name: "testHost")
    shell.navigationDelegate = self
    let html = try! String(
      contentsOf: Bundle.main.resourceURL!.appendingPathComponent("index.html"), encoding: .utf8)
    shell.loadHTMLString(html, baseURL: URL(string: "https://shell.invalid/"))
  }
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { children.closeAll() }
  func userContentController(
    _ controller: WKUserContentController, didReceive message: WKScriptMessage
  ) {
    guard message.webView === shell, message.frameInfo.isMainFrame,
      let command = message.body as? [String: Any]
    else { return }
    if let text = command["results"] as? String {
      let dest = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("ark-runtime-check.json")
      try! text.write(to: dest, atomically: true, encoding: .utf8)
    } else {
      children.perform(command)
    }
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
