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
  private let updates: AutomaticUpdates
  private(set) lazy var menu = QuickMenuState(performance: macTools.performance)
  private var commands: [QuickRow] = []
  private var revision = 0
  private let launcher = LauncherController()
  private let capture = CaptureController()
  private let popover = NSPopover()
  private lazy var status = MenuStatusGroup(performance: macTools.performance)
  private var statusEnabled = false
  private(set) lazy var island = IslandController(monitor: macTools.performance, clipboard: launcher.clipboard)
  private var scope = ""
  private var missingEntryPoint = false

  init(_ shell: WKWebView, macTools tools: MacToolsHub? = nil) {
    macTools = tools ?? MacToolsHub()
    self.shell = shell
    updates = AutomaticUpdates(shell: shell)
    if CaptureShortcut.supported {
      DispatchQueue.main.asyncAfter(deadline: .now() + 4) {
        guard !ProcessInfo.processInfo.isLowPowerModeEnabled, ProcessInfo.processInfo.thermalState.rawValue < 2 else { return }
        ScreenRecognition.warmUp()
      }
    }
    super.init()
    updates.safeToRestart = { [weak self] in self?.canRestart == true }
    macTools.finder.start()
    panels.event = { [weak self] id, token in self?.deliver(id, token: token) }
    if let window = shell.window {
      chrome = WindowChrome.install(on: window, content: shell, host: true)
    }
    // Always provide a native way in while the hidden WebView starts or recovers.
    status.toggle = { [weak self] button, entry, rect in self?.toggleMenu(button, entry: entry, rect: rect) }
    enableStatus(true)
    shell.configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "arkQuick")
    for name in [Notification.Name.NSCalendarDayChanged, .NSSystemTimeZoneDidChange, .NSSystemClockDidChange] {
      NotificationCenter.default.addObserver(self, selector: #selector(clockChanged(_:)), name: name, object: nil)
    }
    popover.delegate = self
    popover.behavior = .transient
    popover.animates = false
    island.model.extensions.plugins = launcher.plugins
    island.model.extensions.combine = { [weak self] urls in self?.capture.combine(urls) }
    island.model.extensions.editImage = { [weak self] data, text in self?.capture.edit(data, recognize: text) }
    launcher.plugins.onChange = { [weak self] in
      self?.island.model.reloadExtensions()
      self?.launcher.refreshPlugins()
      self?.shell?.evaluateJavaScript("window.dispatchEvent(new Event('ark:commands-changed'))")
    }
    launcher.plugins.manager.shortcuts = { [weak self] in self?.select("configure-shortcuts") }
    launcher.choose = { [weak self] id in self?.select(id) }
    launcher.visibilityChanged = { [weak self] visible in self?.island.suppress(.launcher, visible) }
    launcher.results.performance = macTools.performance
    launcher.results.openTool = { [weak self] destination in
      if destination == .clean { self?.startCleanup() }
      else { self?.select(destination.id) }
    }
    macTools.performance.trimLocal = { [weak self] in
      self?.launcher.results.invalidateIcons()
      self?.shell?.evaluateJavaScript("window.dispatchEvent(new Event('ark-memory-pressure'))")
    }
    capture.write = { [weak self] data, type in self?.launcher.clipboard.writeCapture(data, as: type) }
    capture.visibilityChanged = { [weak self] visible in self?.island.suppress(.capture, visible) }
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
    island.model.call = launcher.inputs.call
    island.model.files.process = { [weak self] request in
      guard let self, !self.scope.isEmpty, self.island.model.usable else { return }
      self.island.close()
      self.macTools.finder.submit(request)
    }
    island.model.extensions.translation = capture.translation
    island.model.startCleanup = { [weak self] in self?.startCleanup() }
    menu.startCleanup = { [weak self] in self?.startCleanup() }
    island.model.choose = { [weak self] id in self?.select(id) }
    island.model.showHost = { [weak self] in self?.show() }
    macTools.islandSupported = island.supported
    island.commandsChanged = { [weak self] in
      if let self { self.macTools.islandSupported = self.island.supported }
      self?.shell?.evaluateJavaScript("window.dispatchEvent(new Event('ark:commands-changed'))")
    }
    island.beforeOpen = { [weak self] in
      self?.popover.close()
      self?.launcher.hideIfVisible()
    }
    menu.session.call = { [weak self] method, id, term, reply in
      guard let call = self?.launcher.inputs.call else { reply(nil); return }
      call("menu" + method.prefix(1).uppercased() + String(method.dropFirst()), id, term, reply)
    }
    menu.session.close = { [weak self] _ in self?.popover.close() }
    menu.choose = { [weak self] id in self?.select(id) }
    keys.invoke = { [weak self] id in self?.select(id) }
  }

  private func startCleanup() {
    guard !scope.isEmpty else { return }
    select(MacTool.clean.id)
    macTools.scanCleanupIfIdle()
  }

  private var canRestart: Bool {
    guard !scope.isEmpty, !popover.isShown, !panels.hasOpenPanels, NSApp.modalWindow == nil,
      capture.activity == nil, capture.screenTask == nil, capture.countdown == nil,
      capture.editors.isEmpty, capture.savePanel == nil, capture.pins.isEmpty,
      island.model.page == .rest, island.model.draftNote == nil, !island.model.transaction,
      !island.model.files.busy, !macTools.review.working, macTools.review.progress == nil,
      !macTools.photos.removing, !macTools.performance.releasing else { return false }
    return !NSApp.windows.contains { $0 !== shell?.window && $0.canBecomeKey && ($0.isVisible || $0.isMiniaturized) }
  }

  func reset(reloading: Bool = false) {
    if reloading { chrome?.separate() }
    island.reset()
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
    if !enabled { popover.close() }
    statusEnabled = enabled
    status.apply(menu.presentation, enabled: enabled)
  }

  // Foundation posts its midnight notification from a worker queue. Objective-C
  // selectors don't hop to the main actor, even on a @MainActor class.
  @objc nonisolated private func clockChanged(_ notification: Notification) {
    DispatchQueue.main.async { [weak self] in self?.dayChanged() }
  }

  private func dayChanged() {
    guard !scope.isEmpty else { return }
    status.apply(menu.presentation, enabled: statusEnabled, force: true)
    island.model.refresh()
    shell?.evaluateJavaScript("window.dispatchEvent(new Event('ark:day-changed'))")
    menu.refreshForClockChange()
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

  private func toggleMenu(_ button: NSStatusBarButton? = nil, entry: String? = nil, rect: NSRect? = nil) {
    if popover.isShown {
      let same = menu.standalone == entry
      popover.close()
      if same { return }
    }
    guard let anchor = button ?? status.primaryButton else { return }
    island.suppress(.popover, true)
    QuickMenuPopover.show(popover, anchoredTo: anchor, state: menu, standalone: entry, rect: rect)
    if !popover.isShown { island.suppress(.popover, false) }
  }

  func popoverDidClose(_ notification: Notification) {
    menu.end()
    popover.contentViewController = nil
    island.suppress(.popover, false)
  }

  func show() {
    guard let window = shell?.window else { return }
    NSApp.unhide(nil)
    if window.isMiniaturized { window.deminiaturize(nil) }
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
  }

  private func select(_ id: String, returningTo source: NSWindow? = nil) {
    if id == "menu" { toggleMenu(); return }
    if id == "island" || id == "island:settings" {
      if !scope.isEmpty { island.toggle(settings: id == "island:settings") }
      return
    }
    let islandIDs = island.windowIDs
    island.close()
    let transient = [launcher.windowID, popover.contentViewController?.view.window.map { CGWindowID(max(0, $0.windowNumber)) }]
      .compactMap { $0 }.filter { $0 != 0 }
    popover.close()
    if let tool = MacTool(command: id), !scope.isEmpty {
      launcher.hide()
      macTools.show(tool, returningTo: source)
      return
    }
    if let tool = CaptureShortcut(rawValue: id), !scope.isEmpty {
      launcher.hide()
      capture.transientWindows = Set(transient).union(islandIDs)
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
    case "automaticUpdates":
      if let enabled = data["enabled"] as? Bool { updates.setEnabled(enabled) }
      replyHandler(["enabled": updates.enabled, "idle": updates.permitted], nil)
      return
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
      if data["surface"] as? String == "island", let id = data["slot"] as? String { island.model.sessions.refresh(id: id) }
      else if data["surface"] as? String == "menu" { menu.select(menu.selected, force: true) }
      else { launcher.refreshApplicationPanel() }
    case "islandLive", "islandSettings":
      guard !scope.isEmpty, data["scope"] as? String == scope, island.supported else { replyHandler(false, nil); return }
      if method == "islandSettings" {
        island.toggle(settings: true)
        replyHandler(island.model.page == .edit, nil)
        return
      }
      if let live = IslandLive.decode(data) { island.model.activities.update(live) }
    case "macTools", "macPermissions":
      guard !scope.isEmpty, data["scope"] as? String == scope else { replyHandler(false, nil); return }
      select(method == "macPermissions" ? MacTool.permissions.id : MacTool.monitor.id, returningTo: shell?.window)
      replyHandler(method != "macPermissions" || macTools.page == .permissions || macTools.permissionSheet, nil)
      return
    case "captureSettings":
      guard !scope.isEmpty, data["scope"] as? String == scope, CaptureShortcut.supported else {
        replyHandler(false, nil)
        return
      }
      replyHandler(capture.showPreferences(), nil)
      return
    case "keyboardSettings":
      guard !scope.isEmpty, data["scope"] as? String == scope else { replyHandler(false, nil); return }
      replyHandler(MacSettings.open(.keyboard, from: shell?.window), nil)
      return
    case "commands":
      guard !scope.isEmpty, data["scope"] as? String == scope else { replyHandler(nil, "快捷中心尚未同步"); return }
      let quickLaunch: [String: Any] = [
        "id": "launcher", "title": "方舟快速启动", "menuPanels": true,
        "defaultKey": GlobalKeys.launcherDefault, "systemUsesDefaultKey": GlobalKeys.systemUses(GlobalKeys.launcherDefault),
      ]
      replyHandler([quickLaunch] + island.commands + MacTool.commands + CaptureShortcut.commands + launcher.plugins.commands, nil)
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
        island.select(owner)
        shell?.evaluateJavaScript("window.dispatchEvent(new Event('ark:commands-changed'))")
      }
      let enabled = data["enabled"] as? Bool == true
      let presentation = MenuPresentation.decode(data["menuBar"])
      if let entry = menu.standalone, !presentation.panels.contains(where: { $0.id == entry }) { popover.close() }
      menu.configure(presentation)
      island.sync(data["island"])
      enableStatus(enabled)
      let policy: NSApplication.ActivationPolicy = data["dockVisible"] as? Bool == true ? .regular : .accessory
      if NSApp.activationPolicy() != policy { NSApp.setActivationPolicy(policy) }
      menu.options = data["menu"] as? [String: Bool] ?? [:]
      menu.rows = decoded
      commands = (decoded + extra).filter { CaptureShortcut(rawValue: $0.id) == nil }
      island.model.syncActions(island.supported ? commands : [])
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
      MacSettings.open(.login, from: shell?.window)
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
