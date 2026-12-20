import AppKit
import Carbon
import ServiceManagement
import SwiftUI
import WebKit

@_cdecl("ark_has_quick_center")
public func hasQuickCenter() -> Bool {
  if #available(macOS 12, *) { return true }
  return false
}

@available(macOS 12, *)
@MainActor
final class QuickCenter: NSObject, WKScriptMessageHandlerWithReply, NSWindowDelegate, NSPopoverDelegate {
  private weak var shell: WKWebView?
  private weak var chrome: WindowChrome?
  let panels = QuickPanels()
  private let keys = GlobalKeys()
  private let macTools: MacToolsHub
  private lazy var menu = QuickMenuState(performance: macTools.performance)
  private var commands: [QuickRow] = []
  private var revision = 0
  private let launcher = LauncherController()
  private let capture = CaptureController()
  private let popover = NSPopover()
  private var status: NSStatusItem?
  private lazy var statusDisplay = MenuStatusDisplay(performance: macTools.performance)
  private var scope = ""
  private var missingEntryPoint = false

  init(_ shell: WKWebView, macTools tools: MacToolsHub? = nil) {
    macTools = tools ?? MacToolsHub()
    self.shell = shell
    super.init()
    macTools.finder.start()
    panels.event = { [weak self] id, token in self?.deliver(id, token: token) }
    if let window = shell.window {
      chrome = WindowChrome.install(on: window, content: shell, host: true)
    }
    // Always provide a native way in while the hidden WebView starts or recovers.
    enableStatus(true)
    shell.configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "arkQuick")
    NotificationCenter.default.addObserver(self, selector: #selector(dayChanged),
      name: .NSCalendarDayChanged, object: nil)
    for name in [NSNotification.Name.NSSystemTimeZoneDidChange, NSNotification.Name.NSSystemClockDidChange] {
      NotificationCenter.default.addObserver(self, selector: #selector(dayChanged), name: name, object: nil)
    }
    popover.delegate = self
    popover.behavior = .transient
    popover.animates = false
    launcher.plugins.onChange = { [weak self] in
      self?.launcher.refreshPlugins()
      self?.shell?.evaluateJavaScript("window.dispatchEvent(new Event('ark:commands-changed'))")
    }
    launcher.plugins.manager.shortcuts = { [weak self] in self?.select("configure-shortcuts") }
    launcher.choose = { [weak self] id in self?.select(id) }
    launcher.results.performance = macTools.performance
    launcher.results.openTool = { [weak self] destination in self?.select(destination.id) }
    macTools.performance.trimLocal = { [weak self] in
      self?.launcher.results.invalidateIcons()
      self?.shell?.evaluateJavaScript("window.dispatchEvent(new Event('ark-memory-pressure'))")
    }
    capture.write = { [weak self] data, type in self?.launcher.clipboard.writeCapture(data, as: type) ?? false }
    capture.recoveryChanged = { [weak self] pending in
      self?.launcher.nativeTools = CaptureShortcut.items(recoverable: pending)
    }
    launcher.clipboard.openImage = { [weak self] data, text in
      guard let self, !self.scope.isEmpty else { return }
      self.launcher.hide()
      self.capture.edit(data, recognize: text)
    }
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
    capture.translation = { [weak self] method, id, input, complete in
      guard let call = self?.launcher.inputs.call else { complete(nil); return }
      call(method, id, input, complete)
    }
    menu.session.call = { [weak self] method, id, term, reply in
      guard let call = self?.launcher.inputs.call else { reply(nil); return }
      call("menu" + method.prefix(1).uppercased() + String(method.dropFirst()), id, term, reply)
    }
    menu.session.close = { [weak self] _ in self?.popover.close() }
    menu.choose = { [weak self] id in self?.select(id) }
    keys.invoke = { [weak self] id in self?.select(id) }
  }

  func reset(reloading: Bool = false) {
    if reloading { chrome?.separate() }
    scope = ""
    capture.reset()
    missingEntryPoint = false
    launcher.reset()
    macTools.reset()
    _ = keys.sync([:])
    popover.close()
    menu.end()
    menu.configure(.empty)
    enableStatus(true)
    menu.options = [:]
    menu.rows = []
    commands = []
    menu.query = ""
    panels.dismiss()
  }

  private func enableStatus(_ enabled: Bool) {
    if !enabled {
      popover.close()
      if let status { NSStatusBar.system.removeStatusItem(status) }
      status = nil
    } else if status == nil {
      let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
      item.button?.toolTip = "方舟快捷中心"
      item.button?.target = self
      item.button?.action = #selector(toggleMenu)
      status = item
    }
    statusDisplay.apply(menu.presentation, to: status)
  }

  @objc private func dayChanged() {
    guard !scope.isEmpty else { return }
    statusDisplay.apply(menu.presentation, to: status, force: true)
    shell?.evaluateJavaScript("window.dispatchEvent(new Event('ark:day-changed'))")
    if popover.isShown { menu.end(); menu.begin() }
    launcher.update(commands, revision: revision)
    panels.refresh(icon)
  }

  private func icon(command: String?, title: String) -> NSImage? {
    commands.first { row in
      if let command { return row.id == command }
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
    QuickMenuPopover.show(popover, anchoredTo: anchor, state: menu)
  }

  func popoverDidClose(_ notification: Notification) {
    menu.end()
    popover.contentViewController = nil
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
    let transient = [launcher.windowID, popover.contentViewController?.view.window.map { CGWindowID(max(0, $0.windowNumber)) }]
      .compactMap { $0 }.filter { $0 != 0 }
    popover.close()
    if let tool = MacTool(command: id), !scope.isEmpty {
      launcher.hide()
      macTools.show(tool)
      return
    }
    if let tool = CaptureShortcut(rawValue: id), !scope.isEmpty {
      launcher.hide()
      capture.transientWindows = Set(transient)
      capture.begin(tool)
      return
    }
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
      if id.hasPrefix("action:") && (capture.screenTask != nil || !capture.editors.isEmpty) {
        NSSound.beep()
        return
      }
      if !id.hasPrefix("action:") { show() }
      deliver(id)
    }
  }

  private func deliver(_ id: String, token: String = "", input: String = "") {
    shell?.callAsyncJavaScript("window.__arkQuick?.(scope,id,token,input)",
      arguments: ["scope": scope, "id": id, "token": token, "input": input], in: nil, in: .page, completionHandler: nil)
  }

  func present(_ view: WKWebView, id: String, title: String, token: String, command: String?, size: NSSize?, remember: Bool) {
    panels.present(view, id: id, title: title, token: token, command: command, size: size, icon: icon(command: command, title: title), remember: remember)
  }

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
      if data["surface"] as? String == "menu" { menu.session.saveFailed() }
      else { launcher.panelSaveFailed() }
    case "refreshPanel":
      guard !scope.isEmpty, data["scope"] as? String == scope else { replyHandler(false, nil); return }
      if data["surface"] as? String == "menu" { menu.select(menu.selected, force: true) }
      else { launcher.refreshApplicationPanel() }
    case "macTools":
      guard !scope.isEmpty, data["scope"] as? String == scope else { replyHandler(false, nil); return }
      select(MacTool.monitor.id)
      replyHandler(true, nil)
      return
    case "captureSettings":
      guard !scope.isEmpty, data["scope"] as? String == scope, CaptureShortcut.supported else {
        replyHandler(false, nil)
        return
      }
      replyHandler(capture.showPreferences(), nil)
      return
    case "commands":
      guard !scope.isEmpty, data["scope"] as? String == scope else { replyHandler(nil, "快捷中心尚未同步"); return }
      replyHandler([["id": "launcher", "title": "方舟快速启动", "defaultKey": "Ctrl+Cmd+Space", "menuPanels": true]] + MacTool.commands + CaptureShortcut.commands + launcher.plugins.commands, nil)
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
        let owner = data["owner"] as? String ?? "guest"
        panels.owner = owner
        launcher.plugins.select(owner: owner)
        launcher.clipboard.select(owner: owner)
        macTools.select(owner: owner)
        capture.select(owner: owner)
        shell?.evaluateJavaScript("window.dispatchEvent(new Event('ark:commands-changed'))")
      }
      let enabled = data["enabled"] as? Bool == true
      menu.configure(.decode(data["menuBar"]))
      enableStatus(enabled)
      let policy: NSApplication.ActivationPolicy = data["dockVisible"] as? Bool == true ? .regular : .accessory
      if NSApp.activationPolicy() != policy { NSApp.setActivationPolicy(policy) }
      menu.options = data["menu"] as? [String: Bool] ?? [:]
      menu.rows = decoded
      commands = (decoded + extra).filter { CaptureShortcut(rawValue: $0.id) == nil }
      revision = data["revision"] as? Int ?? 0
      launcher.update(commands, revision: revision)
      if !menu.searchable { menu.query = "" }
      let failed = keys.sync(values)
      // The first sync precedes command discovery. Once bindings are final, never strand a
      // hidden window if the user has disabled the status item and both shortcuts are unavailable.
      if data["commandsReady"] as? Bool == true {
        let unavailable = !enabled && !["launcher", "toggle"].contains(where: { values[$0] != nil && !failed.contains($0) })
        if unavailable && !missingEntryPoint && shell?.window?.isVisible == false { show() }
        missingEntryPoint = unavailable
      }
      replyHandler(failed, nil)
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
    case "raise", "togglePanel", "blocked":
      panels.raise(token: data["token"] as? String, toggle: method == "togglePanel", blocked: method == "blocked")
    case "reset": reset()
    default: replyHandler(nil, "未知操作"); return
    }
    replyHandler(true, nil)
  }
}
