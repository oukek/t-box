import WebKit

// Content and pointer input share one mask. The shell owns the chrome, resize
// grips, global dialogs and menus, including when a window is partially covered.
@available(macOS 12, *)
private final class ApplicationView: WKWebView {
  private var region = CGMutablePath()
  #if os(macOS)
    override func hitTest(_ point: NSPoint) -> NSView? {
      guard !isHidden, region.contains(convert(point, from: superview)) else { return nil }
      return super.hitTest(point)
    }
  #else
    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
      region.contains(point) && super.point(inside: point, with: event)
    }
  #endif
  private var active = false

  private func setActive(_ next: Bool, shell: WKWebView) {
    guard active != next else { return }
    active = next
    #if os(macOS)
      let responder = window?.firstResponder as? NSView
      let ownsFocus = responder === self || responder?.isDescendant(of: self) == true
      if next && !ownsFocus { window?.makeFirstResponder(self) }
      if !next && ownsFocus { window?.makeFirstResponder(shell) }
    #else
      if !next { endEditing(true) }
    #endif
  }

  func apply(_ value: [String: Any], shell: WKWebView) {
    guard let box = value["box"] as? [CGFloat], box.count == 4,
      let pieces = value["pieces"] as? [[CGFloat]], !pieces.isEmpty,
      let width = value["viewport"] as? CGFloat, width > 0
    else {
      setActive(false, shell: shell)
      isHidden = true
      return
    }
    let scale = shell.bounds.width / width
    func rect(_ a: [CGFloat]) -> CGRect {
      CGRect(x: a[0] * scale, y: a[1] * scale, width: a[2] * scale, height: a[3] * scale)
    }
    var boundsInHost = rect(box)
    #if os(macOS)
      if !shell.isFlipped { boundsInHost.origin.y = shell.bounds.height - boundsInHost.maxY }
    #endif
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    frame = boundsInHost
    region = CGMutablePath()
    for piece in pieces where piece.count == 4 {
      var part = rect(piece)
      #if os(macOS)
        if !isFlipped { part.origin.y = bounds.height - part.maxY }
      #endif
      region.addRect(part)
    }
    let mask = CAShapeLayer()
    mask.frame = bounds
    mask.path = region
    #if os(macOS)
      layer?.maskedCorners = isFlipped
        ? [.layerMinXMaxYCorner, .layerMaxXMaxYCorner]
        : [.layerMinXMinYCorner, .layerMaxXMinYCorner]
      layer?.cornerRadius = (value["radius"] as? CGFloat ?? 0) * scale
      layer?.masksToBounds = true
      layer?.mask = mask
    #else
      layer.maskedCorners = [.layerMinXMaxYCorner, .layerMaxXMaxYCorner]
      layer.cornerRadius = (value["radius"] as? CGFloat ?? 0) * scale
      layer.masksToBounds = true
      layer.mask = mask
    #endif
    isHidden = false
    setActive(value["active"] as? Bool == true, shell: shell)
    CATransaction.commit()
  }
}

@available(macOS 12, *)
@MainActor
final class WindowCompositor: NSObject, WKScriptMessageHandler {
  private weak var shell: WKWebView?
  private let origins: [URL]
  private var loadingObservation: NSKeyValueObservation?
  private var documentID: String?
  private lazy var runtime: RuntimeWebViews = {
    let manager = RuntimeWebViews(
      load: { _ in nil },
      attach: { [weak self] view in
        guard let shell = self?.shell else { return }
        view.isHidden = true
        view.frame = shell.bounds
        #if os(macOS)
          view.wantsLayer = true
        #else
          view.scrollView.contentInsetAdjustmentBehavior = .never
        #endif
        shell.addSubview(view)
      },
      receive: { [weak self] id, data, lost in
        self?.shell?.callAsyncJavaScript(
          "window.__arkDeliver?.(id,body,lost)",
          arguments: ["id": id, "body": data ?? [:], "lost": lost], in: nil, in: .page,
          completionHandler: nil)
      })
    manager.makeView = { ApplicationView(frame: .zero, configuration: $0) }
    manager.entry = { command in
      guard let entry = command["entry"] as? String, let url = URL(string: entry),
        url.scheme == "http", url.host == "127.0.0.1", url.port != nil,
        url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
        url.path.range(of: "^/[a-f0-9-]{24,128}/[a-f0-9]{64}/?$", options: .regularExpression)
          != nil
      else { return nil }
      return URL(string: entry + "#tbox-host=https%3A%2F%2Fruntime.invalid&tbox-local=1")
    }
    return manager
  }()

  init(shell: WKWebView, origins: [URL]) {
    self.shell = shell
    self.origins = origins
    super.init()
    shell.configuration.userContentController.add(self, name: "arkWindows")
    loadingObservation = shell.observe(\.isLoading, options: .new) { [weak self] shell, _ in
      MainActor.assumeIsolated {
        guard shell.isLoading, let self, self.documentID != nil else { return }
        self.documentID = nil
        self.runtime.closeAll()
      }
    }
  }

  func userContentController(
    _ controller: WKUserContentController, didReceive message: WKScriptMessage
  ) {
    guard let shell, message.webView === shell, message.frameInfo.isMainFrame,
      let command = message.body as? [String: Any],
      let session = command["session"] as? String, UUID(uuidString: session) != nil
    else { return }
    let origin = message.frameInfo.securityOrigin
    guard
      origins.contains(where: {
        $0.scheme == origin.protocol && $0.host == origin.host && ($0.port ?? 0) == origin.port
      })
    else { return }
    if command["action"] as? String == "reset" {
      runtime.closeAll()
      documentID = session
      return
    }
    guard session == documentID else { return }
    if command["action"] as? String == "layout",
      let items = command["items"] as? [String: [String: Any]]
    {
      for (id, item) in items {
        (runtime.view(id) as? ApplicationView)?.apply(item, shell: shell)
      }
      return
    }
    runtime.perform(command)
  }
}

#if os(macOS)
  @_cdecl("ark_attach_compositor")
  @MainActor
  public func attachCompositor(_ pointer: UnsafeMutableRawPointer) {
    if #available(macOS 12, *) {
      let shell = Unmanaged<WKWebView>.fromOpaque(pointer).takeUnretainedValue()
      _ = WindowCompositor(shell: shell, origins: [URL(string: "tauri://localhost")!])
    }
  }
#endif
