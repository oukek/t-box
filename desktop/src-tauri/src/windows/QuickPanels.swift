import AppKit
import CryptoKit
import WebKit

// Nonactivating panels can receive keys while another application owns the menu.
private final class QuickPanel: NSPanel {
  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    if event.modifierFlags.intersection([.command, .control, .option, .shift]) == .command,
      ["q", "w"].contains(event.charactersIgnoringModifiers?.lowercased() ?? "") {
      if !event.isARepeat { performClose(nil) }
      return true
    }
    return super.performKeyEquivalent(with: event)
  }
}

/// A document window can coexist with the transient input panel. A compositor
/// view belongs to exactly one panel, even if another window has the same title.
@available(macOS 12, *)
@MainActor
final class QuickPanels: NSObject, NSWindowDelegate {
  private struct Surface {
    let window: NSPanel
    let bar: WindowChrome
    let token: String
    let command: String?
    let document: Bool
  }
  private var windows = [String: Surface]()
  var event: ((String, String) -> Void)?
  var owner = "guest"

  var hasOpenPanels: Bool { !windows.isEmpty }
  func contains(_ id: String) -> Bool { windows[id] != nil }

  func refresh(_ icon: (String?, String) -> NSImage?) {
    for item in windows.values { item.bar.icon(icon(item.command, item.window.title)) }
  }

  func present(_ view: WKWebView, id: String, title: String, token: String, command: String?,
               size: NSSize?, icon: NSImage?, remember: Bool = true) {
    guard UUID(uuidString: token) != nil else { return }
    for key in Array(windows.keys) {
      if key == id || windows[key]?.token == token || (size == nil && windows[key]?.document == false) {
        dismiss(key)
      }
    }
    let screen = NSScreen.screens.first { $0.frame.contains(NSEvent.mouseLocation) } ?? NSScreen.main
    let frame = screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 800, height: 700)
    let width = min(max(350, size?.width ?? 490), frame.width - 32)
    let height = min(max(360, size?.height ?? 680), frame.height - 64)
    let window = QuickPanel(contentRect: NSRect(x: floor(frame.midX-width/2), y: floor(frame.midY-height/2), width: width, height: height),
      styleMask: [.titled, .closable, .miniaturizable, .resizable, .nonactivatingPanel, .fullSizeContentView], backing: .buffered, defer: false)
    window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
    window.isReleasedWhenClosed = false
    window.hidesOnDeactivate = false
    window.level = .floating
    window.minSize = NSSize(width: min(350, width), height: min(size == nil ? 390 : 360, height))
    window.title = title
    if remember, size != nil, let command {
      let display = screen?.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber
      let group = command.split(separator: ":").prefix(2).joined(separator: ":")
      let key = SHA256.hash(data: Data((owner + "/" + group).utf8)).map { String(format: "%02x", $0) }.joined()
      let name = "ark.quick.document.\(key).\(display?.stringValue ?? "main")"
      if window.setFrameUsingName(name), !frame.contains(window.frame) {
        let restored = window.frame
        let w = min(frame.width, restored.width), h = min(frame.height, restored.height)
        window.setFrame(NSRect(x: frame.midX-w/2, y: frame.midY-h/2, width: w, height: h), display: false)
      }
      window.setFrameAutosaveName(name)
    }
    view.removeFromSuperview()
    view.isHidden = false
    view.frame = window.contentView!.bounds
    view.autoresizingMask = [.width, .height]
    window.contentView?.addSubview(view)
    let bar = WindowChrome.install(on: window, content: view, icon: icon)
    windows[id] = Surface(window: window, bar: bar, token: token, command: command, document: size != nil)
    window.delegate = self
    window.makeKeyAndOrderFront(nil)
    window.makeFirstResponder(view)
  }

  func raise(token: String?, toggle: Bool = false, blocked: Bool = false) {
    guard let item = windows.values.first(where: { token != nil ? $0.token == token : !$0.document }) else { return }
    let window = item.window
    if toggle && item.document && window.isKeyWindow && window.isVisible && !window.isMiniaturized {
      window.orderOut(nil)
      return
    }
    if window.isMiniaturized { window.deminiaturize(nil) }
    window.makeKeyAndOrderFront(nil)
    if blocked {
      let original = window.title
      if !original.hasPrefix("请先") {
        window.title = "请先关闭当前快捷窗口 · " + original
        item.bar.title(window.title)
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak window, weak bar = item.bar] in
          window?.title = original
          bar?.title()
        }
      }
      NSSound.beep()
    }
  }

  func dismiss(_ id: String? = nil) {
    for key in id.map({ [$0] }) ?? Array(windows.keys) {
      guard let item = windows.removeValue(forKey: key) else { continue }
      item.window.delegate = nil
      item.window.close()
    }
  }

  private func match(_ notification: Notification) -> (key: String, value: Surface)? {
    guard let window = notification.object as? NSWindow else { return nil }
    return windows.first { $0.value.window === window }
  }

  func windowWillClose(_ notification: Notification) {
    guard let item = match(notification) else { return }
    item.value.window.delegate = nil
    windows[item.key] = nil
    event?("close", item.value.token)
  }

  func windowDidBecomeKey(_ notification: Notification) {
    if let item = match(notification) { event?("focus", item.value.token) }
  }
  func windowDidResignKey(_ notification: Notification) {
    if let item = match(notification) { event?("blur", item.value.token) }
  }
}
