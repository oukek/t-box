import AppKit
import AuthenticationServices

private final class AppleWebLogin: NSObject, ASWebAuthenticationPresentationContextProviding {
    static let shared = AppleWebLogin()
    var session: ASWebAuthenticationSession?
    var window: NSWindow?

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        window ?? ASPresentationAnchor()
    }

    func start(_ url: URL, completion: @escaping (String) -> Void) {
        guard session == nil, let anchor = NSApp.keyWindow ?? NSApp.mainWindow else {
            completion("failed")
            return
        }
        window = anchor
        let auth = ASWebAuthenticationSession(url: url, callbackURLScheme: "arkapple") { [weak self] callback, error in
            self?.session = nil
            self?.window = nil
            if let callback, callback.host == "login" {
                completion(callback.absoluteString)
            } else {
                completion((error as? ASWebAuthenticationSessionError)?.code == .canceledLogin ? "cancel" : "failed")
            }
        }
        auth.presentationContextProvider = self
        session = auth
        if !auth.start() {
            window = nil
            session = nil
            completion("failed")
        }
    }
}

@_cdecl("ark_apple_login")
public func arkAppleLogin(_ raw: UnsafePointer<CChar>, _ context: UnsafeMutableRawPointer,
                          _ finish: @escaping @convention(c) (UnsafeMutableRawPointer, UnsafePointer<CChar>) -> Void) {
    let text = String(cString: raw)
    let address = UInt(bitPattern: context)
    DispatchQueue.main.async {
        let complete: (String) -> Void = { value in
            value.withCString { finish(UnsafeMutableRawPointer(bitPattern: address)!, $0) }
        }
        guard let url = URL(string: text), url.scheme == "https", url.host == "appleid.apple.com",
              url.path == "/auth/authorize", url.port == nil else {
            complete("failed")
            return
        }
        AppleWebLogin.shared.start(url, completion: complete)
    }
}
