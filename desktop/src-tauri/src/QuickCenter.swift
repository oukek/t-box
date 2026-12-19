import AppKit
import Carbon
import ServiceManagement
import SwiftUI
import WebKit

// Keep explicit Quit (including system logout and updater termination) intact.
// The shortcut belongs to the active window, never to the global hotkey registry.
@MainActor
func installWindowCloseShortcut() {
  guard let menu = NSApp.mainMenu?.items.first?.submenu,
    let quit = menu.items.first(where: { $0.action == #selector(NSApplication.terminate(_:)) }),
    !menu.items.contains(where: { $0.action == #selector(NSWindow.performClose(_:)) && $0.keyEquivalent == "q" })
  else { return }
  quit.keyEquivalent = ""
  let close = NSMenuItem(title: "关闭当前窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "q")
  close.keyEquivalentModifierMask = .command
  menu.insertItem(close, at: menu.index(of: quit))
}

// Nonactivating panels can receive keys while another application owns the menu.
private final class QuickPanel: NSPanel {
  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    if event.modifierFlags.intersection([.command, .control, .option, .shift]) == .command,
      event.charactersIgnoringModifiers?.lowercased() == "q" {
      if !event.isARepeat { performClose(nil) }
      return true
    }
    return super.performKeyEquivalent(with: event)
  }
}

@available(macOS 12, *)
@MainActor
final class QuickCenter: NSObject, WKScriptMessageHandlerWithReply, NSWindowDelegate {
  private weak var shell: WKWebView?
  private weak var chrome: WindowChrome?
  private weak var panelBar: WindowChrome?
  private let keys = GlobalKeys()
  private let menu = QuickMenuState()
  private var commands: [QuickRow] = []
  private var revision = 0
  private let launcher = LauncherController()
  private let popover = NSPopover()
  private var status: NSStatusItem?
  private var scope = ""
  private var panel: NSPanel?
  private var panelCommand: String?
  private(set) var panelID: String?
  private var token = ""

  init(_ shell: WKWebView) {
    self.shell = shell
    super.init()
    if let window = shell.window {
      chrome = WindowChrome.install(on: window, content: shell, host: true)
    }
    if let event = NSAppleEventManager.shared().currentAppleEvent,
      event.eventID == kAEOpenApplication, event.paramDescriptor(forKeyword: keyAELaunchedAsLogInItem) != nil {
      shell.window?.orderOut(nil)
    }
    shell.configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "arkQuick")
    NotificationCenter.default.addObserver(self, selector: #selector(dayChanged),
      name: .NSCalendarDayChanged, object: nil)
    popover.behavior = .transient
    popover.animates = false
    launcher.plugins.onChange = { [weak self] in
      self?.launcher.refreshPlugins()
      self?.shell?.evaluateJavaScript("window.dispatchEvent(new Event('ark:commands-changed'))")
    }
    launcher.plugins.manager.shortcuts = { [weak self] in self?.select("configure-shortcuts") }
    launcher.choose = { [weak self] id in self?.select(id) }
    launcher.draft = { [weak self] id, text in self?.deliver(id, input: text) }
    launcher.openContent = { [weak self] in self?.show() }
    launcher.inputs.call = { [weak self] method, id, term, callback in
      guard let self, !self.scope.isEmpty, let shell = self.shell else { callback(nil); return }
      let active = self.scope
      shell.callAsyncJavaScript("return await window.__arkQuery?.(scope,method,id,term)",
        arguments: ["scope": active, "method": method, "id": id, "term": term],
        in: nil, in: .page) { [weak self] result in
          guard self?.scope == active else { return }
          callback(try? result.get())
        }
    }
    if let appMenu = NSApp.mainMenu?.items.first?.submenu {
      let item = NSMenuItem(title: "方舟快速启动…", action: #selector(toggleLauncher), keyEquivalent: "")
      item.target = self
      appMenu.insertItem(item, at: min(1, appMenu.numberOfItems))
      let plugins = NSMenuItem(title: "快速启动插件…", action: #selector(managePlugins), keyEquivalent: "")
      plugins.target = self
      appMenu.insertItem(plugins, at: min(2, appMenu.numberOfItems))
    }
    menu.choose = { [weak self] id in self?.select(id) }
    keys.invoke = { [weak self] id in self?.select(id) }
  }

  func reset(reloading: Bool = false) {
    if reloading { chrome?.separate() }
    scope = ""
    launcher.reset()
    _ = keys.sync([:])
    popover.close()
    enableStatus(false)
    menu.rows = []
    commands = []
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

  @objc private func dayChanged() {
    guard !scope.isEmpty else { return }
    menu.objectWillChange.send()
    launcher.update(commands, revision: revision)
    if let panel { panelBar?.icon(icon(for: panel.title)) }
  }

  private func icon(for title: String) -> NSImage? {
    commands.first { row in
      if let panelCommand { return row.id == panelCommand }
      return row.id.hasPrefix("action:") && row.title == title
    }?.artwork
      .flatMap { Data(base64Encoded: $0) }.flatMap { NSImage(data: $0) }
  }

  @objc private func managePlugins() {
    popover.close()
    if !scope.isEmpty { launcher.plugins.manager.show() }
  }

  @objc private func toggleLauncher() {
    popover.close()
    launcher.toggle()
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
    case "launcher": toggleLauncher()
    case "plugins": managePlugins()
    case let command where command.hasPrefix("plugin:"):
      launcher.activatePlugin(String(command.dropFirst(7)))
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

  private func deliver(_ id: String, input: String = "") {
    shell?.callAsyncJavaScript("window.__arkQuick?.(scope,id,token,input)",
      arguments: ["scope": scope, "id": id, "token": token, "input": input], in: nil, in: .page, completionHandler: nil)
  }

  func present(_ view: WKWebView, id: String, title: String, token: String, command: String? = nil) {
    dismiss()
    panelCommand = command
    let screen = NSScreen.screens.first { $0.frame.contains(NSEvent.mouseLocation) } ?? NSScreen.main
    let frame = screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 800, height: 700)
    let width = min(490, frame.width - 32), height = min(680, frame.height - 72)
    let window = QuickPanel(contentRect: NSRect(x: frame.midX-width/2, y: frame.midY-height/2, width: width, height: height),
      styleMask: [.titled, .closable, .miniaturizable, .resizable, .nonactivatingPanel], backing: .buffered, defer: false)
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
    panelBar = WindowChrome.install(on: window, content: view, icon: icon(for: title))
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
    panelCommand = nil
    token = ""
  }

  func windowWillClose(_ notification: Notification) {
    guard let window = notification.object as? NSWindow, window === panel else { return }
    // Let AppKit close immediately, even when the shell is suspended.
    deliver("close")
    window.delegate = nil
    panel = nil
    panelID = nil
    panelCommand = nil
    token = ""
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
    case "chrome":
      guard let chrome else { replyHandler(false, nil); return }
      if let width = data["width"] as? CGFloat, let height = data["height"] as? CGFloat,
        let start = data["start"] as? CGFloat, let end = data["end"] as? CGFloat {
        chrome.integrate(width: width, height: height, start: start, end: end)
      } else { chrome.separate() }
      replyHandler(true, nil)
      return
    case "panelSaveFailed":
      guard !scope.isEmpty, data["scope"] as? String == scope else { replyHandler(false, nil); return }
      launcher.panelSaveFailed()
    case "refreshPanel":
      guard !scope.isEmpty, data["scope"] as? String == scope else { replyHandler(false, nil); return }
      launcher.refreshApplicationPanel()
    case "commands":
      guard !scope.isEmpty, data["scope"] as? String == scope else { replyHandler(nil, "快捷中心尚未同步"); return }
      replyHandler([["id": "launcher", "title": "方舟快速启动", "defaultKey": "Ctrl+Cmd+Space"]] + launcher.plugins.commands, nil)
      return
    case "sync":
      guard let next = data["scope"] as? String, UUID(uuidString: next) != nil,
        let values = data["keys"] as? [String:String], values.count <= 64,
        let rows = data["rows"] as? [Any], let json = try? JSONSerialization.data(withJSONObject: rows),
        let decoded = try? JSONDecoder().decode([QuickRow].self, from: json),
        let more = try? JSONSerialization.data(withJSONObject: data["additional"] as? [Any] ?? []),
        let extra = try? JSONDecoder().decode([QuickRow].self, from: more)
      else { replyHandler(nil, "快捷中心配置无效"); return }
      if scope != next {
        reset()
        scope = next
        launcher.plugins.select(owner: data["owner"] as? String ?? "guest")
        shell?.evaluateJavaScript("window.dispatchEvent(new Event('ark:commands-changed'))")
      }
      enableStatus(data["enabled"] as? Bool == true)
      menu.options = data["menu"] as? [String: Bool] ?? [:]
      menu.rows = decoded
      commands = decoded + extra
      revision = data["revision"] as? Int ?? 0
      launcher.update(commands, revision: revision)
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
    case "quit":
      replyHandler(true, nil)
      NSApp.terminate(nil)
      return
    case "show": show()
    case "plugins":
      guard !scope.isEmpty else { replyHandler(nil, "快捷中心尚未同步"); return }
      managePlugins()
    case "blocked":
      if panel?.isMiniaturized == true { panel?.deminiaturize(nil) }
      panel?.makeKeyAndOrderFront(nil)
      if let panel {
        let original = panel.title
        if !original.hasPrefix("请先") {
          panel.title = "请先关闭当前快捷窗口 · " + original
          panelBar?.title(panel.title)
          DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak panel, weak panelBar] in
            panel?.title = original
            panelBar?.title()
          }
        }
      }
      NSSound.beep()
    case "raise":
      if panel?.isMiniaturized == true { panel?.deminiaturize(nil) }
      panel?.makeKeyAndOrderFront(nil)
    case "reset": reset()
    default: replyHandler(nil, "未知操作"); return
    }
    replyHandler(true, nil)
  }
}
