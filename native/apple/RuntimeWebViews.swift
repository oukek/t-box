import WebKit

/// Each instance belongs to a single host document. Only the privileged shell
/// may call perform. Its loader supplies an already verified, self-contained
/// package; child messages can never select a package, a peer or a native plugin.
@available(macOS 12, *)
@MainActor
final class RuntimeWebViews: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
  typealias Object = [String: Any]
  private var views: [String: WKWebView] = [:]
  var entry: ((Object) -> URL?)?
  var makeView: ((WKWebViewConfiguration) -> WKWebView)?
  func view(_ id: String) -> WKWebView? { views[id] }
  // Layout and focus can change while WebKit is still starting a process.
  // Do not evaluate against the initial blank document.
  private var pending: [String: [Object]] = [:]
  private var loading = Set<String>()
  private let load: (Object) -> String?
  private let attach: (WKWebView) -> Void
  private let receive: (String, Object?, Bool) -> Void
  private static let handler = "arkRuntime"

  init(
    load: @escaping (Object) -> String?, attach: @escaping (WKWebView) -> Void,
    receive: @escaping (String, Object?, Bool) -> Void
  ) {
    self.load = load
    self.attach = attach
    self.receive = receive
  }

  func perform(_ command: Object) {
    guard let id = command["id"] as? String, UUID(uuidString: id) != nil else { return }
    let payload = command["payload"] as? Object
    switch command["action"] as? String {
    case "open":
      guard views[id] == nil, let handshake = payload,
        let context = handshake["context"] as? Object,
        let data = try? JSONSerialization.data(withJSONObject: handshake),
        let json = String(data: data, encoding: .utf8)
      else {
        fail(id)
        return
      }
      let url = entry?(command)
      guard url != nil || entry == nil else {
        fail(id)
        return
      }
      let config = WKWebViewConfiguration()
      config.websiteDataStore = .nonPersistent()
      let controller = config.userContentController
      controller.add(self, name: Self.handler)
      // Activation is outside the SDK channel. A background app must not
      // be able to raise its window by posting a fabricated focus message.
      if makeView != nil {
        controller.add(self, contentWorld: .defaultClient, name: "arkTouch")
        controller.addUserScript(WKUserScript(source: """
          addEventListener('pointerdown', e => {
            if (e.isTrusted) window.webkit.messageHandlers.arkTouch.postMessage(true)
          }, true)
          """, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .defaultClient))
      }
      let script = """
        (() => {
          const channel = new MessageChannel()
          channel.port1.onmessage = ({data}) => window.webkit.messageHandlers.arkRuntime.postMessage(JSON.stringify(data))
          window.arkReceive = data => channel.port1.postMessage(data)
          addEventListener('load', () => {
            dispatchEvent(new MessageEvent('message', {
              source:window, origin:'https://runtime.invalid', ports:[channel.port2], data:\(json)
            }))
          }, {once:true})
        })()
        """
      controller.addUserScript(
        WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
      let view = makeView?(config) ?? WKWebView(frame: .zero, configuration: config)
      views[id] = view
      loading.insert(id)
      pending[id] = []
      view.navigationDelegate = self
      attach(view)
      if let url {
        view.load(URLRequest(url: url))
      } else if let html = load(context) {
        view.loadHTMLString(
          html,
          baseURL: URL(string: "https://runtime.invalid/#tbox-host=https%3A%2F%2Fruntime.invalid"))
      } else {
        fail(id)
      }
    case "message":
      guard let view = views[id], let payload else { return }
      if pending[id] != nil {
        guard pending[id]!.count < 128 else { fail(id); return }
        pending[id]?.append(payload)
      } else {
        send(payload, to: view, id: id)
      }
    case "focus":
      #if os(macOS)
        if let view = views[id] { view.window?.makeFirstResponder(view) }
      #else
        views[id]?.becomeFirstResponder()
      #endif
    case "close": remove(id)
    default: break
    }
  }

  private func send(_ payload: Object, to view: WKWebView, id: String) {
    view.callAsyncJavaScript(
      "window.arkReceive(message)", arguments: ["message": payload], in: nil, in: .page
    ) { [weak self, weak view] result in
      guard let self, let view, self.views[id] === view else { return }
      if case .failure = result { self.fail(id) }
    }
  }

  func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
    guard let id = key(webView), let queued = pending.removeValue(forKey: id) else { return }
    if makeView != nil { receive(id, ["type": "ark.committed"], false) }
    for payload in queued { send(payload, to: webView, id: id) }
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    if let id = key(webView) { fail(id) }
  }

  private func remove(_ id: String) {
    pending.removeValue(forKey: id)
    loading.remove(id)
    guard let view = views.removeValue(forKey: id) else { return }
    view.navigationDelegate = nil
    view.configuration.userContentController.removeScriptMessageHandler(forName: Self.handler)
    view.configuration.userContentController.removeScriptMessageHandler(forName: "arkTouch", contentWorld: .defaultClient)
    view.stopLoading()
    view.removeFromSuperview()
  }

  func closeAll() {
    for id in Array(views.keys) { remove(id) }
  }

  private func fail(_ id: String) {
    remove(id)
    receive(id, nil, true)
  }

  private func key(_ view: WKWebView) -> String? {
    views.first { $0.value === view }?.key
  }

  func webView(
    _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    guard action.targetFrame?.isMainFrame == true, let id = key(webView),
      loading.remove(id) != nil
    else {
      decisionHandler(.cancel)
      return
    }
    decisionHandler(.allow)
  }

  func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    if let id = key(webView) { fail(id) }
  }

  func webView(
    _ webView: WKWebView, didReceiveServerRedirectForProvisionalNavigation navigation: WKNavigation!
  ) {
    if let id = key(webView) { fail(id) }
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    if let id = key(webView) { fail(id) }
  }

  func userContentController(
    _ controller: WKUserContentController, didReceive message: WKScriptMessage
  ) {
    guard message.frameInfo.isMainFrame, let sender = message.webView, let id = key(sender) else { return }
    if message.name == "arkTouch" {
      if !sender.isHidden { receive(id, ["type": "ark.activate"], false) }
      return
    }
    guard let text = message.body as? String, let data = text.data(using: .utf8),
      let object = try? JSONSerialization.jsonObject(with: data) as? Object
    else { return }
    if let type = object["type"] as? String, type.hasPrefix("ark.") { return }
    receive(id, object, false)
  }
}
