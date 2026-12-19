import SwiftUI
import WebKit

/// Isolated rendering only. Plugin JavaScript runs in QuickJS, never in the
/// document or the main shell's content world.
@available(macOS 12, *)
struct PluginPage: NSViewRepresentable {
  let session: PluginSession
  @Binding var ready: Bool

  static func template(_ source: String, state: [String: String]) -> String {
    let pattern = try! NSRegularExpression(pattern: #"\{\{([\w.-]{1,64})\}\}"#)
    let original = source as NSString
    var result = ""
    var cursor = 0
    var bytes = 0
    for match in pattern.matches(in: source, range: NSRange(location: 0, length: original.length)) {
      let literal = original.substring(with: NSRange(location: cursor, length: match.range.location - cursor))
      let key = original.substring(with: match.range(at: 1))
      let escaped = (state[key] ?? "").replacingOccurrences(of: "&", with: "&amp;")
        .replacingOccurrences(of: "<", with: "&lt;").replacingOccurrences(of: ">", with: "&gt;")
        .replacingOccurrences(of: "\"", with: "&quot;").replacingOccurrences(of: "'", with: "&#39;")
      bytes += literal.utf8.count + escaped.utf8.count
      guard bytes <= 128 * 1024 else { return "页面内容过大" }
      result += literal
      result += escaped
      cursor = NSMaxRange(match.range)
    }
    let tail = original.substring(from: cursor)
    guard bytes + tail.utf8.count <= 128 * 1024 else { return "页面内容过大" }
    return result + tail
  }

  func makeCoordinator() -> Coordinator { Coordinator(session, ready: $ready) }
  func makeNSView(context: Context) -> WKWebView {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    config.defaultWebpagePreferences.allowsContentJavaScript = false
    config.preferences.javaScriptCanOpenWindowsAutomatically = false
    config.mediaTypesRequiringUserActionForPlayback = .all
    config.userContentController.add(context.coordinator, contentWorld: .defaultClient, name: "action")
    let script = """
    document.addEventListener('click', event => {
      if (!event.isTrusted) return
      const button = event.target.closest('[data-ark-action]')
      if (!button) return
      event.preventDefault()
      const fields = Object.create(null)
      for (const field of document.querySelectorAll('input[name],textarea[name]')) {
        if (field.type !== 'file') fields[field.name] = field.value
      }
      window.webkit.messageHandlers.action.postMessage({id:button.dataset.arkAction,fields})
    }, true)
    """
    config.userContentController.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart,
      forMainFrameOnly: true, in: .defaultClient))
    let web = WKWebView(frame: .zero, configuration: config)
    web.navigationDelegate = context.coordinator
    web.uiDelegate = context.coordinator
    web.underPageBackgroundColor = .clear
    web.allowsLinkPreview = false
    let page = """
    <!doctype html><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-src 'none'; object-src 'none'">
    <meta name="referrer" content="no-referrer">
    <style>:root{color-scheme:light dark}body{font:14px system-ui;margin:0;overflow-wrap:anywhere}button{cursor:pointer}input[type=file]{display:none!important}</style>
    \(session.page)
    """
    context.coordinator.startTimeout(web)
    web.loadHTMLString(page, baseURL: nil)
    return web
  }
  func updateNSView(_ web: WKWebView, context: Context) {}
  static func dismantleNSView(_ web: WKWebView, coordinator: Coordinator) {
    web.configuration.userContentController.removeScriptMessageHandler(forName: "action", contentWorld: .defaultClient)
    coordinator.stopTimeout()
    web.stopLoading()
    web.navigationDelegate = nil
    web.uiDelegate = nil
  }

  final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    weak var session: PluginSession?
    private var initial = true
    private var timeout: Task<Void, Never>?
    let revision: Int
    private let ready: Binding<Bool>
    init(_ session: PluginSession, ready: Binding<Bool>) {
      self.session = session
      self.revision = session.revision
      self.ready = ready
    }

    @MainActor func startTimeout(_ web: WKWebView) {
      timeout = Task { [weak self, weak web] in
        try? await Task.sleep(nanoseconds: 5_000_000_000)
        guard !Task.isCancelled else { return }
        web?.stopLoading()
        self?.failed()
      }
    }
    func stopTimeout() {
      timeout?.cancel()
      timeout = nil
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
      stopTimeout()
      guard let session, session.revision == revision else { return }
      ready.wrappedValue = true
      let layout = """
        ({height:Math.ceil(document.body.getBoundingClientRect().height),
          buttons:Array.from(document.querySelectorAll('[data-ark-action]')).slice(0,100).map(b => b.dataset.arkAction)})
        """
      webView.evaluateJavaScript(layout, in: nil, in: .defaultClient) { [weak self] result in
        guard let self, let session = self.session, session.revision == self.revision,
              let value = try? result.get() as? [String: Any],
              let height = value["height"] as? CGFloat else { return }
        session.renderedPage(buttons: value["buttons"] as? [String] ?? [], height: height)
      }
    }

    private func failed() {
      stopTimeout()
      guard let session, session.revision == revision else { return }
      ready.wrappedValue = true
      session.fail("插件界面加载失败，请重试")
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failed() }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failed() }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
      guard session?.revision == revision, message.frameInfo.isMainFrame, let data = message.body as? [String: Any],
            let id = data["id"] as? String, let fields = data["fields"] as? [String: String] else { return }
      session?.invoke(id, values: fields)
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
      guard initial, action.targetFrame?.isMainFrame == true, action.request.url?.absoluteString == "about:blank" else {
        decisionHandler(.cancel)
        return
      }
      initial = false
      decisionHandler(.allow)
    }
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
      completionHandler(nil)
    }
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
      decisionHandler(.deny)
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
      failed()
    }
  }
}
