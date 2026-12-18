import AppKit
import Carbon
import ServiceManagement
import SwiftUI
import WebKit

@available(macOS 12, *)
@MainActor
final class QuickCenter: NSObject, WKScriptMessageHandlerWithReply, NSWindowDelegate {
  private weak var shell: WKWebView?
  private let keys = GlobalKeys()
  private let menu = QuickMenuState()
  private let popover = NSPopover()
  private var status: NSStatusItem?
  private var scope = ""
  private var panel: NSPanel?
  private(set) var panelID: String?
  private var token = ""

  init(_ shell: WKWebView) {
    self.shell = shell
    super.init()
    if let event = NSAppleEventManager.shared().currentAppleEvent,
      event.eventID == kAEOpenApplication, event.paramDescriptor(forKeyword: keyAELaunchedAsLogInItem) != nil {
      shell.window?.orderOut(nil)
    }
    shell.configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "arkQuick")
    popover.behavior = .transient
    popover.animates = false
    menu.choose = { [weak self] id in self?.select(id) }
    keys.invoke = { [weak self] id in self?.select(id) }
  }

  func reset() {
    scope = ""
    _ = keys.sync([:])
    popover.close()
    enableStatus(false)
    menu.rows = []
    menu.query = ""
    dismiss()
  }

  private func enableStatus(_ enabled: Bool) {
    if !enabled {
      popover.close()
      if let status { NSStatusBar.system.removeStatusItem(status) }
      status = nil
    } else if status == nil {
      let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
      item.button?.image = NSImage(systemSymbolName: "ferry.fill", accessibilityDescription: "方舟快捷中心") ?? NSImage(systemSymbolName: "square.grid.2x2.fill", accessibilityDescription: "方舟快捷中心")
      item.button?.toolTip = "方舟快捷中心"
      item.button?.target = self
      item.button?.action = #selector(toggleMenu)
      status = item
    }
  }

  @objc private func toggleMenu() {
    if popover.isShown { popover.close(); return }
    guard let anchor = status?.button else { return }
    menu.query = ""
    popover.contentViewController = NSHostingController(rootView: QuickMenu(state: menu))
    popover.show(relativeTo: anchor.bounds, of: anchor, preferredEdge: .minY)
    popover.contentViewController?.view.window?.makeKey()
  }

  func show() {
    guard let window = shell?.window else { return }
    NSApp.unhide(nil)
    if window.isMiniaturized { window.deminiaturize(nil) }
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
  }

  private func select(_ id: String) {
    if id == "menu" { toggleMenu(); return }
    popover.close()
    switch id {
    case "quit": NSApp.terminate(nil)
    case "show": show()
    case "toggle":
      if let window = shell?.window, window.isKeyWindow { window.orderOut(nil) } else { show() }
    default:
      guard !scope.isEmpty else { return }
      if !id.hasPrefix("action:") { show() }
      deliver(id)
    }
  }

  private func deliver(_ id: String) {
    shell?.callAsyncJavaScript("window.__arkQuick?.(scope,id,token)",
      arguments: ["scope": scope, "id": id, "token": token], in: nil, in: .page, completionHandler: nil)
  }

  func present(_ view: WKWebView, id: String, title: String, token: String) {
    dismiss()
    let screen = NSScreen.screens.first { $0.frame.contains(NSEvent.mouseLocation) } ?? NSScreen.main
    let frame = screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 800, height: 700)
    let width = min(490, frame.width - 32), height = min(680, frame.height - 72)
    let window = NSPanel(contentRect: NSRect(x: frame.midX-width/2, y: frame.midY-height/2, width: width, height: height),
      styleMask: [.titled, .closable, .resizable, .nonactivatingPanel], backing: .buffered, defer: false)
    window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
    window.isReleasedWhenClosed = false
    window.hidesOnDeactivate = false
    window.level = .floating
    window.minSize = NSSize(width: 350, height: 390)
    window.title = title
    window.delegate = self
    view.removeFromSuperview()
    view.isHidden = false
    view.frame = window.contentView!.bounds
    view.autoresizingMask = [.width, .height]
    window.contentView?.addSubview(view)
    panel = window
    panelID = id
    self.token = token
    window.makeKeyAndOrderFront(nil)
    window.makeFirstResponder(view)
  }

  func dismiss() {
    panel?.delegate = nil
    panel?.close()
    panel = nil
    panelID = nil
    token = ""
  }

  func windowShouldClose(_ sender: NSWindow) -> Bool {
    deliver("close")
    return false
  }
  func windowDidBecomeKey(_ notification: Notification) { deliver("focus") }
  func windowDidResignKey(_ notification: Notification) { deliver("blur") }

  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
    replyHandler: @escaping (Any?, String?) -> Void) {
    let origin = message.frameInfo.securityOrigin
    guard message.webView === shell, message.frameInfo.isMainFrame, origin.protocol == "tauri",
      origin.host == "localhost", origin.port == 0, let data = message.body as? [String: Any],
      let method = data["method"] as? String else { replyHandler(nil, "无效来源"); return }
    switch method {
    case "sync":
      guard let next = data["scope"] as? String, UUID(uuidString: next) != nil,
        let values = data["keys"] as? [String:String], values.count <= 64,
        let rows = data["rows"] as? [Any], let json = try? JSONSerialization.data(withJSONObject: rows),
        let decoded = try? JSONDecoder().decode([QuickRow].self, from: json)
      else { replyHandler(nil, "快捷中心配置无效"); return }
      if scope != next { reset(); scope = next }
      enableStatus(data["enabled"] as? Bool == true)
      menu.options = data["menu"] as? [String: Bool] ?? [:]
      menu.rows = decoded
      if !menu.searchable { menu.query = "" }
      replyHandler(keys.sync(values), nil)
      return
    case "startup":
      if #available(macOS 13, *), Bundle.main.bundleURL.pathExtension == "app" {
        let service = SMAppService.mainApp
        do {
          if let enabled = data["enabled"] as? Bool {
            if enabled { try service.register() } else { try service.unregister() }
          }
          replyHandler(service.status == .requiresApproval ? "approval" : service.status == .enabled ? "on" : "off", nil)
        } catch { replyHandler(nil, "无法更改登录项，请在系统设置中检查权限") }
      } else { replyHandler("unsupported", nil) }
      return
    case "approval":
      if #available(macOS 13, *) { SMAppService.openSystemSettingsLoginItems() }
    case "show": show()
    case "blocked":
      panel?.makeKeyAndOrderFront(nil)
      if let panel {
        let original = panel.title
        if !original.hasPrefix("请先") {
          panel.title = "请先保存或关闭当前窗口 · " + original
          DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak panel] in panel?.title = original }
        }
      }
      NSSound.beep()
    case "raise": panel?.makeKeyAndOrderFront(nil)
    case "reset": reset()
    default: replyHandler(nil, "未知操作"); return
    }
    replyHandler(true, nil)
  }
}
