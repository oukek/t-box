import AppKit

// Keep explicit Quit (including system logout and updater termination) intact.
// The shortcut belongs to the active window, never to the global hotkey registry.
@MainActor
func installWindowCloseShortcut(in menu: NSMenu? = nil) {
  guard let menu = menu ?? NSApp.mainMenu?.items.first?.submenu,
    let quit = menu.items.first(where: { $0.action == #selector(NSApplication.terminate(_:)) }),
    !menu.items.contains(where: { $0.action == #selector(NSWindow.performClose(_:)) && $0.keyEquivalent == "q" })
  else { return }
  quit.keyEquivalent = ""
  let close = NSMenuItem(title: "关闭当前窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "q")
  close.keyEquivalentModifierMask = .command
  // Respond to Command-Q without adding a visible close row to the app menu.
  close.isHidden = true
  close.allowsKeyEquivalentWhenHidden = true
  menu.insertItem(close, at: menu.index(of: quit))
}

/// Keep the titled window's native resize, Spaces, accessibility and close
/// delegate behavior. Only the presentation and the drag surface are ours.
@available(macOS 12, *)
@MainActor
final class WindowChrome: NSView {
  private static let height: CGFloat = 42
  private weak var document: NSView?
  private let glass = WindowMaterial(.sidebar)
  private let label = NSTextField(labelWithString: "")
  private let badge = NSImageView()
  private let separator = NSBox()
  private let controls: [WindowControl]
  private let host: Bool
  private var inline = false
  private var dragRange: ClosedRange<CGFloat>?
  private var chromeHeight = WindowChrome.height
  private let workspaceTitle: String

  @discardableResult
  static func install(on window: NSWindow, content: NSView, host: Bool = false,
                      icon: NSImage? = nil) -> WindowChrome {
    let parent: NSView
    if let existing = window.contentView, existing !== content, content.superview === existing {
      parent = existing
    } else {
      parent = NSView(frame: window.contentView?.bounds ?? content.bounds)
      window.contentView = parent
      parent.addSubview(content)
    }
    window.titleVisibility = .hidden
    window.titlebarAppearsTransparent = true
    window.titlebarSeparatorStyle = .none
    window.isMovableByWindowBackground = false
    window.styleMask.insert(.fullSizeContentView)
    window.toolbar = nil
    let chrome = WindowChrome(title: window.title, host: host, panel: window is NSPanel, icon: icon)
    chrome.document = content
    parent.addSubview(chrome, positioned: .above, relativeTo: content)
    content.autoresizingMask = [.width, .height]
    parent.postsFrameChangedNotifications = true
    let center = NotificationCenter.default
    center.addObserver(chrome, selector: #selector(layoutDocument), name: NSView.frameDidChangeNotification, object: parent)
    for name in [NSWindow.didEnterFullScreenNotification, NSWindow.didExitFullScreenNotification,
                 NSWindow.didBecomeKeyNotification, NSWindow.didResignKeyNotification] {
      center.addObserver(chrome, selector: #selector(refresh), name: name, object: window)
    }
    chrome.refresh()
    return chrome
  }

  private init(title: String, host: Bool, panel: Bool, icon: NSImage?) {
    self.host = host
    workspaceTitle = title
    controls = [.close, .minimize, panel ? .zoom : .fullscreen].map { WindowControl($0) }
    super.init(frame: .zero)
    // Quick applications use a light canvas even when the desktop is dark.
    if panel { appearance = NSAppearance(named: .aqua) }
    addSubview(glass)
    separator.boxType = .separator
    addSubview(separator)
    label.font = .systemFont(ofSize: 13, weight: .semibold)
    label.textColor = .labelColor
    label.lineBreakMode = .byTruncatingTail
    label.maximumNumberOfLines = 1
    label.alignment = .center
    label.stringValue = title
    addSubview(label)
    badge.image = icon ?? NSImage(systemSymbolName: host ? "ferry.fill" : "puzzlepiece.extension.fill",
                                  accessibilityDescription: nil)
    badge.imageScaling = .scaleProportionallyUpOrDown
    badge.contentTintColor = .secondaryLabelColor
    addSubview(badge)
    for control in controls { addSubview(control) }
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  func icon(_ image: NSImage?) {
    if let image { badge.image = image }
  }

  func title(_ next: String? = nil) {
    label.stringValue = next ?? workspaceTitle
    needsLayout = true
  }

  /// The shell reserves the leading controls in its own menu. Only the empty
  /// space between the two menus is draggable, never a button or a popup.
  func integrate(width: CGFloat, height: CGFloat, start: CGFloat, end: CGFloat) {
    guard host, let parent = superview, width > 0, height >= 32, height <= 90,
          start.isFinite, end.isFinite, width.isFinite else { return }
    let factor = parent.bounds.width / width
    guard (0.5...2).contains(factor) else { return }
    if !inline { appearance = NSAppearance(named: .darkAqua) }
    inline = true
    chromeHeight = height * factor
    dragRange = start < end ? (max(0, start) * factor)...(max(0, end) * factor) : nil
    layoutDocument()
  }

  func separate() {
    guard inline else { return }
    inline = false
    appearance = nil
    chromeHeight = Self.height
    dragRange = nil
    layoutDocument()
  }

  @objc private func refresh() {
    guard let window else { return }
    for id in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] {
      window.standardWindowButton(id)?.isHidden = true
    }
    // AppKit detaches the title bar into a child window on entering a
    // full-screen Space. Even an empty bar can paint over our first 32 pt.
    // Only touch the detached owner of this window's standard controls.
    if window.styleMask.contains(.fullScreen) {
      Self.hideDetachedTitlebar(window.standardWindowButton(.closeButton)?.window, of: window)
    }
    for control in controls {
      control.isEnabled = !(control.kind == .minimize && window.styleMask.contains(.fullScreen))
      control.needsDisplay = true
    }
    layoutDocument()
  }

  static func hideDetachedTitlebar(_ strip: NSWindow?, of window: NSWindow) {
    guard let strip, strip !== window, strip.parent === window else { return }
    strip.ignoresMouseEvents = true
    // The system animates alpha again after didEnterFullScreen. Leave its
    // transition intact and clear the unused drawing surface instead.
    strip.isOpaque = false
    strip.backgroundColor = .clear
    strip.contentView?.isHidden = true
    strip.hasShadow = false
  }

  @objc private func layoutDocument() {
    guard let parent = superview, let document else { return }
    let bounds = parent.bounds
    let inset = inline ? 0 : chromeHeight
    let content = NSRect(x: 0, y: parent.isFlipped ? inset : 0, width: bounds.width,
                         height: max(0, bounds.height - inset))
    if document.frame != content { document.frame = content }
    frame = NSRect(x: 0, y: parent.isFlipped ? 0 : bounds.height - chromeHeight,
                   width: bounds.width, height: chromeHeight)
    needsLayout = true
  }

  override func layout() {
    super.layout()
    for view in [glass, separator, label, badge] as [NSView] { view.isHidden = inline }
    glass.frame = bounds
    separator.frame = NSRect(x: 0, y: 0, width: bounds.width, height: 1)
    for (i, control) in controls.enumerated() {
      control.frame = NSRect(x: 11 + CGFloat(i) * 21, y: floor(bounds.midY - 10), width: 20, height: 20)
    }
    let width = min(max(0, bounds.width - 202), ceil(label.attributedStringValue.size().width) + 12)
    let x = round((bounds.width - width - 24) / 2)
    badge.frame = NSRect(x: x + 4, y: floor(bounds.midY - 9), width: 18, height: 18)
    label.frame = NSRect(x: x + 24, y: floor(bounds.midY - label.intrinsicContentSize.height / 2),
                         width: width, height: label.intrinsicContentSize.height)
  }

  override func hitTest(_ point: NSPoint) -> NSView? {
    let here = convert(point, from: superview)
    guard !isHidden, bounds.contains(here) else { return nil }
    if let control = controls.first(where: { $0.frame.contains(here) }) { return control }
    return !inline || dragRange?.contains(here.x) == true ? self : nil
  }

  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

  override func mouseDown(with event: NSEvent) {
    guard let window, window.attachedSheet == nil else { return }
    if event.clickCount == 2 { window.zoom(nil) }
    else if !window.styleMask.contains(.fullScreen) { window.performDrag(with: event) }
  }
}

@available(macOS 12, *)
private final class WindowControl: NSButton {
  enum Kind { case close, minimize, zoom, fullscreen }
  let kind: Kind
  private var hovered = false
  private var tracking: NSTrackingArea?

  init(_ kind: Kind) {
    self.kind = kind
    super.init(frame: .zero)
    isBordered = false
    title = ""
    target = self
    action = #selector(invokeWindowAction)
    let text: String
    switch kind {
    case .close: text = "关闭窗口"
    case .minimize: text = "最小化"
    case .zoom: text = "缩放窗口"
    case .fullscreen: text = "切换全屏"
    }
    toolTip = text
    setAccessibilityLabel(text)
    focusRingType = .exterior
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    if let tracking { removeTrackingArea(tracking) }
    let area = NSTrackingArea(rect: .zero, options: [.activeAlways, .mouseEnteredAndExited, .inVisibleRect], owner: self)
    addTrackingArea(area)
    tracking = area
  }

  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func mouseEntered(with event: NSEvent) { hovered = true; needsDisplay = true }
  override func mouseExited(with event: NSEvent) { hovered = false; needsDisplay = true }

  override func draw(_ dirtyRect: NSRect) {
    let color: NSColor
    let symbol: String
    switch kind {
    case .close: color = NSColor(srgbRed: 1, green: 0.41, blue: 0.38, alpha: 1); symbol = "xmark"
    case .minimize: color = NSColor(srgbRed: 1, green: 0.75, blue: 0.28, alpha: 1); symbol = "minus"
    case .zoom, .fullscreen:
      color = NSColor(srgbRed: 0.24, green: 0.80, blue: 0.57, alpha: 1)
      symbol = window?.styleMask.contains(.fullScreen) == true ? "arrow.down.right.and.arrow.up.left" : "plus"
    }
    let active = window?.isKeyWindow == true || hovered
    let fill = isEnabled && active ? color : NSColor.secondaryLabelColor.withAlphaComponent(0.48)
    let circle = NSBezierPath(ovalIn: bounds.insetBy(dx: 3.5, dy: 3.5))
    fill.withAlphaComponent(isHighlighted ? 0.65 : fill.alphaComponent).setFill()
    circle.fill()
    NSColor.black.withAlphaComponent(0.14).setStroke()
    circle.lineWidth = 0.5
    circle.stroke()
    if hovered && isEnabled, let glyph = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(pointSize: 8, weight: .bold).applying(.init(paletteColors: [.black.withAlphaComponent(0.66)]))) {
      glyph.draw(in: bounds.insetBy(dx: 6.5, dy: 6.5))
    }
  }

  @objc private func invokeWindowAction() {
    guard let window else { return }
    switch kind {
    case .close: window.performClose(nil)
    case .minimize: window.miniaturize(nil)
    case .zoom: window.zoom(nil)
    case .fullscreen:
      if NSEvent.modifierFlags.contains(.option) { window.zoom(nil) }
      else { window.toggleFullScreen(nil) }
    }
  }
}
