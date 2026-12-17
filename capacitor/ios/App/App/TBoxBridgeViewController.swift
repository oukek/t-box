import AuthenticationServices
import Capacitor
import WebKit

/** Every native plugin is privileged. Isolated app frames must use the host SDK instead. */
final class TBoxBridgeViewController: CAPBridgeViewController {
  private var guardedMessages: MainFrameNativeMessages?
  override func capacitorDidLoad() {
    super.capacitorDidLoad()
    guard let bridge = bridge as? CapacitorBridge, let controller = webView?.configuration.userContentController else { return }
    bridge.registerPluginInstance(ArkAppleLogin())
    let handler = MainFrameNativeMessages(original: bridge.webViewDelegationHandler, allowed: [bridge.config.localURL, bridge.config.serverURL])
    controller.removeScriptMessageHandler(forName: "bridge")
    controller.add(handler, name: "bridge")
    guardedMessages = handler
    if let webView {
      _ = WindowCompositor(shell: webView, origins: [bridge.config.localURL])
    }
  }
}
private final class MainFrameNativeMessages: NSObject, WKScriptMessageHandler {
  private weak var original: WKScriptMessageHandler?
  private let allowed: [URL]
  init(original: WKScriptMessageHandler, allowed: [URL]) { self.original = original; self.allowed = allowed }
  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    let origin = message.frameInfo.securityOrigin
    guard NativeBridgePolicy.allows(mainFrame: message.frameInfo.isMainFrame, scheme: origin.protocol, host: origin.host, port: origin.port, allowed: allowed) else { return }
    original?.userContentController(controller, didReceive: message)
  }
}

@objc(ArkAppleLogin)
final class ArkAppleLogin: CAPPlugin, CAPBridgedPlugin, ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
  let identifier = "ArkAppleLogin"
  let jsName = "ArkAppleLogin"
  let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "authorize", returnType: CAPPluginReturnPromise)]
  private var pending: CAPPluginCall?
  private var controller: ASAuthorizationController?
  private weak var anchor: UIWindow?

  @objc func authorize(_ call: CAPPluginCall) {
    DispatchQueue.main.async {
      guard self.pending == nil, let window = self.bridge?.viewController?.view.window,
            let nonce = call.getString("nonce"), let state = call.getString("state") else {
        call.reject("暂时无法打开 Apple 登录")
        return
      }
      let request = ASAuthorizationAppleIDProvider().createRequest()
      request.nonce = nonce
      request.state = state
      let auth = ASAuthorizationController(authorizationRequests: [request])
      self.pending = call
      self.anchor = window
      self.controller = auth
      auth.delegate = self
      auth.presentationContextProvider = self
      auth.performRequests()
    }
  }

  func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
    anchor ?? ASPresentationAnchor()
  }

  func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
    defer { pending = nil; self.controller = nil }
    guard let credential = authorization.credential as? ASAuthorizationAppleIDCredential,
          let data = credential.authorizationCode, let code = String(data: data, encoding: .utf8),
          let state = credential.state else {
      pending?.reject("Apple 授权信息不完整")
      return
    }
    pending?.resolve(["code": code, "state": state])
  }

  func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
    defer { pending = nil; self.controller = nil }
    if (error as? ASAuthorizationError)?.code == .canceled {
      pending?.resolve(["cancelled": true])
    } else {
      pending?.reject("Apple 授权未完成，请稍后重试")
    }
  }
}
