import WebKit

// Shell overlays clip both rendering and input. Transparent resize grips only
// intercept input, so the app can paint up to the actual window edge.
@available(macOS 12, *)
private final class ApplicationView: WKWebView {
  private var region: CGPath = CGMutablePath()
  private var grips: [CGRect] = []
  private func accepts(_ point: CGPoint) -> Bool {
    region.contains(point) && !grips.contains { $0.contains(point) }
  }
  #if os(macOS)
    override func hitTest(_ point: NSPoint) -> NSView? {
      if window is NSPanel { return super.hitTest(point) }
      guard !isHidden, accepts(convert(point, from: superview)) else { return nil }
      return super.hitTest(point)
    }
  #else
    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
      accepts(point) && super.point(inside: point, with: event)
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
      let pieces = value["pieces"] as? [[CGFloat]],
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
      // Tauri can extend the shell under the macOS title bar. DOM coordinates
      // start at the web viewport, while child NSViews use the full shell bounds.
      // Older shells only send the width. Never inset a full-height viewport twice.
      let safeTop = shell.safeAreaInsets.top
      let excluded = (value["viewportHeight"] as? CGFloat).map {
        max(0, shell.bounds.height - $0 * scale)
      } ?? safeTop
      boundsInHost.origin.y += min(safeTop, excluded)
      if !shell.isFlipped { boundsInHost.origin.y = shell.bounds.height - boundsInHost.maxY }
    #endif
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    frame = boundsInHost
    func local(_ values: [CGFloat]) -> CGRect {
      var part = rect(values)
      #if os(macOS)
        if !isFlipped { part.origin.y = bounds.height - part.maxY }
      #endif
      return part
    }
    let path = CGMutablePath()
    grips = (value["grips"] as? [[CGFloat]] ?? []).filter { $0.count == 4 }.map(local)
    let visible = value["visible"] as? [[CGFloat]] ?? pieces
    let rounded = value["rounded"] as? [[CGFloat]] ?? []
    if #available(macOS 13, iOS 16, *) {
      for piece in visible where piece.count == 4 { path.addRect(local(piece)) }
      region = path
      for cut in rounded where cut.count == 5 {
        let r = cut[4] * scale
        let hole = CGPath(roundedRect: local(cut), cornerWidth: r, cornerHeight: r, transform: nil)
        region = region.subtracting(hole)
      }
    } else {
      let rectangular = value["rectangular"] as? [[CGFloat]] ?? visible
      for piece in rectangular where piece.count == 4 {
        path.addRect(local(piece))
      }
      region = path
    }
    let mask = CAShapeLayer()
    mask.frame = bounds
    mask.path = region
    #if os(macOS)
      let backing = layer
    #else
      let backing: CALayer? = layer
    #endif
    backing?.maskedCorners = [.layerMinXMaxYCorner, .layerMaxXMaxYCorner]
    backing?.cornerRadius = (value["radius"] as? CGFloat ?? 0) * scale
    backing?.masksToBounds = true
    backing?.mask = mask
    if region.isEmpty {
      isHidden = true
      setActive(false, shell: shell)
      CATransaction.commit()
      return
    }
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
  #if os(macOS)
    private var quick: QuickCenter?
    private var needsWake = false

    private func observeShellVisibility(_ shell: WKWebView) {
      // Match the desktop base while WebKit has no backing surface.
      let background = NSColor(srgbRed: 23 / 255, green: 52 / 255, blue: 72 / 255, alpha: 1)
      shell.underPageBackgroundColor = background
      shell.window?.backgroundColor = background
      let center = NotificationCenter.default
      center.addObserver(
        self, selector: #selector(visibilityChanged(_:)),
        name: NSWindow.didChangeOcclusionStateNotification, object: shell.window)
      for name in [NSApplication.willUnhideNotification, NSApplication.willBecomeActiveNotification] {
        center.addObserver(self, selector: #selector(visibilityChanged(_:)), name: name, object: NSApp)
      }
    }

    @objc private func visibilityChanged(_ event: Notification) {
      guard let shell, let window = shell.window else { return }
      if event.name == NSWindow.didChangeOcclusionStateNotification {
        guard event.object as? NSWindow === window else { return }
        if !window.occlusionState.contains(.visible) {
          needsWake = true
          return
        }
      }
      // Activation and uncovering can arrive in either order. Wake once per occlusion.
      guard needsWake, !window.isMiniaturized else { return }
      needsWake = false
      guard !shell.isLoading, shell.url != nil else { return }
      // Start WebKit IPC before activation finishes. No reload, timer or saved screen image.
      shell.evaluateJavaScript(
        "void requestAnimationFrame(() => {})", in: nil, in: .defaultClient, completionHandler: nil)
      shell.needsDisplay = true
    }
  #endif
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
        #if os(macOS)
          if lost { self?.quick?.panels.dismiss(id) }
        #endif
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
    #if os(macOS)
      quick = QuickCenter(shell)
      observeShellVisibility(shell)
    #endif
    shell.configuration.userContentController.add(self, name: "arkWindows")
    loadingObservation = shell.observe(\.isLoading, options: .new) { [weak self] shell, _ in
      MainActor.assumeIsolated {
        guard shell.isLoading, let self else { return }
        #if os(macOS)
          self.quick?.reset(reloading: true)
        #endif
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
      #if os(macOS)
        quick?.panels.dismiss()
      #endif
      runtime.closeAll()
      documentID = session
      return
    }
    guard session == documentID else { return }
    if command["action"] as? String == "layout",
      let items = command["items"] as? [String: [String: Any]]
    {
      for (id, item) in items {
        #if os(macOS)
          if quick?.panels.contains(id) == true { continue }
        #endif
        (runtime.view(id) as? ApplicationView)?.apply(item, shell: shell)
      }
      return
    }
    runtime.perform(command)
    #if os(macOS)
      if let id = command["id"] as? String {
        if command["action"] as? String == "open", let title = command["panel"] as? String,
          let token = command["token"] as? String, let view = runtime.view(id) {
          var size: NSSize?
          if let width = command["panelWidth"] as? CGFloat, let height = command["panelHeight"] as? CGFloat,
             width.isFinite, height.isFinite, width > 0, height > 0 {
            size = NSSize(width: width, height: height)
          }
          quick?.present(view, id: id, title: title, token: token, command: command["panelCommand"] as? String, size: size, remember: command["panelRemember"] as? Bool ?? true)
        } else if command["action"] as? String == "close" {
          quick?.panels.dismiss(id)
        }
      }
    #endif
  }
}

#if os(macOS)
  @_cdecl("ark_attach_compositor")
  @MainActor
  public func attachCompositor(_ pointer: UnsafeMutableRawPointer) {
    installWindowCloseShortcut()
    if #available(macOS 12, *) {
      let shell = Unmanaged<WKWebView>.fromOpaque(pointer).takeUnretainedValue()
      _ = WindowCompositor(shell: shell, origins: [URL(string: "tauri://localhost")!])
    }
  }
#endif
