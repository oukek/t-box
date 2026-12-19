import AppKit
import SwiftUI

// AppKit may change only the marked range while a Chinese IME is composing.
// The regular field delegate does not see every one of those edits.
private final class SearchFieldEditor: NSTextView {
  var compositionChanged: (() -> Void)?
  private(set) var marking = false
  var acceptsPair: ((String) -> Bool)?

  override func insertText(_ text: Any, replacementRange: NSRange) {
    let key = (text as? NSAttributedString)?.string ?? text as? String ?? ""
    let value = string as NSString
    let range = replacementRange.location != NSNotFound ? replacementRange : hasMarkedText() ? markedRange() : selectedRange()
    guard !marking, ["(", "（", "()", "（）", ")", "）"].contains(key), range.location != NSNotFound,
          NSMaxRange(range) <= value.length else {
      super.insertText(text, replacementRange: replacementRange)
      return
    }
    if [")", "）"].contains(key) {
      if range.length == 0, range.location < value.length, acceptsPair?(string) == true,
         [")", "）"].contains(value.substring(with: NSRange(location: range.location, length: 1))) {
        setSelectedRange(NSRange(location: range.location + 1, length: 0))
      } else { super.insertText(text, replacementRange: replacementRange) }
      return
    }
    let full = key.hasPrefix("（")
    let inside = hasMarkedText() ? "" : value.substring(with: range)
    let pair = (full ? "（" : "(") + inside + (full ? "）" : ")")
    guard acceptsPair?(value.replacingCharacters(in: range, with: pair)) == true else {
      super.insertText(text, replacementRange: replacementRange)
      return
    }
    super.insertText(pair, replacementRange: range)
    setSelectedRange(NSRange(location: range.location + 1, length: inside.utf16.count))
  }

  override func deleteBackward(_ sender: Any?) {
    let range = selectedRange()
    let value = string as NSString
    if !hasMarkedText(), range.length == 0, range.location > 0, range.location < value.length,
       ["(", "（"].contains(value.substring(with: NSRange(location: range.location - 1, length: 1))),
       [")", "）"].contains(value.substring(with: NSRange(location: range.location, length: 1))),
       acceptsPair?(string) == true {
      setSelectedRange(NSRange(location: range.location - 1, length: 2))
    }
    super.deleteBackward(sender)
  }

  override func setMarkedText(_ text: Any, selectedRange: NSRange, replacementRange: NSRange) {
    marking = true
    super.setMarkedText(text, selectedRange: selectedRange, replacementRange: replacementRange)
    marking = false
    compositionChanged?()
  }

  override func unmarkText() {
    super.unmarkText()
    // An input method can replace the marked range in the same turn.
    DispatchQueue.main.async { [weak self] in self?.compositionChanged?() }
  }
}

private final class SearchPanel: NSPanel {
  var dismiss: (() -> Void)?
  var escape: (() -> Void)?
  var submit: ((NSEvent) -> Bool)?
  var queueEdit: ((NSEvent) -> Bool)?
  override var canBecomeKey: Bool { true }
  override func sendEvent(_ event: NSEvent) {
    if event.type == .keyDown && event.keyCode == 53 && attachedSheet == nil,
       (firstResponder as? NSTextInputClient)?.hasMarkedText() != true {
      if !event.isARepeat { escape?() }
      return
    }
    if event.type == .keyDown, attachedSheet == nil, event.modifierFlags.intersection([.command, .control]).isEmpty,
       (firstResponder as? NSTextInputClient)?.hasMarkedText() != true, queueEdit?(event) == true { return }
    if event.type == .keyDown, [36, 76].contains(event.keyCode), attachedSheet == nil,
       (firstResponder as? NSTextInputClient)?.hasMarkedText() != true, submit?(event) == true { return }
    super.sendEvent(event)
  }
  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    if event.modifierFlags.intersection([.command, .control, .option, .shift]) == .command,
       event.charactersIgnoringModifiers == "q" {
      dismiss?()
      return true
    }
    return super.performKeyEquivalent(with: event)
  }
}

@available(macOS 12, *)
@MainActor
final class LauncherController: NSObject, NSTextFieldDelegate, NSWindowDelegate {
  private let panel = SearchPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel],
    backing: .buffered, defer: false)
  private let input = NSTextField()
  private let editor = SearchFieldEditor()
  private let results = LauncherResults()
  let plugins: LauncherPlugins
  let inputs = LauncherInputs()
  private let application = ApplicationPanel()
  private var catalogRevision = -1
  var openContent: (() -> Void)?
  var draft: ((String, String) -> Void)?
  private var workspace: [LauncherItem] = []
  private var local: [LauncherItem] = []
  private var recent: [String] = []
  private var scanning = false
  private var lastScan = Date.distantPast
  private let metadata = NSMetadataQuery()
  private var refreshAfterScan = false
  private var maximumHeight: CGFloat = 456
  private var opening = false
  private var selectedByUser = false
  private var generation = 0
  var choose: ((String) -> Void)?

  init(worker: URL? = Bundle.main.executableURL, library: PluginLibrary? = nil) {
    plugins = LauncherPlugins(runner: PluginRunner(executable: worker), library: library ?? PluginLibrary())
    super.init()
    panel.title = "方舟快速启动"
    panel.isReleasedWhenClosed = false
    panel.level = .floating
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
    panel.backgroundColor = .clear
    panel.isOpaque = false
    panel.hasShadow = true
    panel.hidesOnDeactivate = false
    panel.delegate = self
    panel.dismiss = { [weak self] in self?.hide() }
    panel.escape = { [weak self] in
      guard let self else { return }
      if self.inputs.request != nil || self.plugins.session != nil || self.application.request != nil { self.replaceInput("") }
      else { self.hide() }
    }
    panel.queueEdit = { [weak self] event in
      guard let self, self.panel.firstResponder === self.editor, self.application.request != nil else { return false }
      return self.application.queueEdit(submit: [36, 76].contains(event.keyCode)) { [weak self] in
        guard let self, self.panel.isVisible, self.panel.firstResponder === self.editor else { return }
        self.panel.sendEvent(event)
      }
    }
    panel.submit = { [weak self] event in
      guard let self, self.panel.firstResponder === self.editor else { return false }
      let alternate = event.modifierFlags.contains(.shift)
      if let plugin = self.plugins.session {
        if !event.isARepeat { plugin.submit(alternate: alternate) }
        return true
      }
      guard self.application.request != nil else { return false }
      if !event.isARepeat { self.application.submit(alternate: alternate) }
      return true
    }
    editor.acceptsPair = { [weak self] text in
      guard let self, case .unique(let match) = LauncherRequest.resolve(text, in: self.workspace),
        let input = self.workspace.first(where: { $0.id == match.id })?.input else { return false }
      return input.panel == true && input.pattern != nil
    }
    application.resize = { [weak self] in self?.fitResults() }
    application.fill = { [weak self] text in
      guard let self, case .unique(let match) = LauncherRequest.resolve(text, in: self.workspace),
            match.id == self.application.request?.id else { self?.replaceInput(""); return }
      self.replaceInput(text, force: true)
    }
    application.close = { [weak self] show in
      self?.hide()
      if show { self?.openContent?() }
    }
    let surface = WindowMaterial(.popover, outlined: true)
    panel.contentView = surface
    let glass = NSImageView(image: NSImage(systemSymbolName: "magnifyingglass", accessibilityDescription: nil)!)
    glass.contentTintColor = LauncherStyle.tint
    glass.symbolConfiguration = .init(pointSize: 21, weight: .regular)
    input.placeholderString = "搜索本机应用、方舟应用或快捷操作"
    input.setAccessibilityLabel("快速启动搜索")
    input.isBordered = false
    input.drawsBackground = false
    input.focusRingType = .none
    input.font = .systemFont(ofSize: 21, weight: .medium)
    input.usesSingleLineMode = true
    input.delegate = self
    editor.isFieldEditor = true
    editor.compositionChanged = { [weak self] in
      guard let self, self.panel.isVisible, self.panel.firstResponder === self.editor,
        self.editor.hasMarkedText() || self.results.composing else { return }
      self.selectedByUser = false
      self.refresh()
    }
    let content = NSHostingView(rootView: LauncherResultsView(results: results))
    for view in [glass, input, content] as [NSView] {
      view.translatesAutoresizingMaskIntoConstraints = false
      surface.addSubview(view)
    }
    NSLayoutConstraint.activate([
      glass.leadingAnchor.constraint(equalTo: surface.leadingAnchor, constant: 20),
      glass.centerYAnchor.constraint(equalTo: input.centerYAnchor),
      input.leadingAnchor.constraint(equalTo: glass.trailingAnchor, constant: 12),
      input.trailingAnchor.constraint(equalTo: surface.trailingAnchor, constant: -20),
      input.centerYAnchor.constraint(equalTo: surface.topAnchor, constant: 33),
      content.topAnchor.constraint(equalTo: surface.topAnchor, constant: 66),
      content.bottomAnchor.constraint(equalTo: surface.bottomAnchor),
      content.leadingAnchor.constraint(equalTo: surface.leadingAnchor),
      content.trailingAnchor.constraint(equalTo: surface.trailingAnchor),
    ])
    inputs.render = { [weak self] items, hint in
      guard let self else { return }
      self.results.inApplication = true
      self.results.message = items.isEmpty ? hint : ""
      self.results.hint = items.isEmpty ? "" : hint
      self.results.replace(items, preserve: self.selectedByUser)
      self.fitResults()
    }
    inputs.submitted = { [weak self] in
      if let self, let id = self.results.selected { self.open(id) }
    }
    plugins.onRender = { [weak self] session in
      self?.results.plugin = session
      if session != nil { self?.fitResults() }
    }
    plugins.library.reservedKeyword = { [weak self] keyword in
      guard let self else { return false }
      return LauncherRequest.resolve(keyword + " ", in: self.workspace) != nil
    }
    plugins.manager.test = { [weak self] id in self?.activatePlugin(id) }
    plugins.onFinish = { [weak self] type, value in
      guard let self else { return }
      switch type {
      case .open:
        let key = "app:" + value
        guard self.workspace.contains(where: { $0.id == key }) else {
          self.plugins.session?.fail("应用没有安装或当前账号不可用")
          return
        }
        self.hide()
        self.choose?(key)
      case .fill:
        // A plugin can replace its own arguments, never dispatch a second
        // provider or send its results to application content search.
        guard let keyword = self.plugins.session?.keyword else { return }
        self.replaceInput(keyword + " " + String(value.prefix(4096)))
      case .close: self.hide()
      default: break
      }
    }
    results.open = { [weak self] id in self?.open(id) }
    metadata.predicate = NSPredicate(format: "%K == %@", NSMetadataItemContentTypeKey, "com.apple.application-bundle")
    metadata.searchScopes = LocalApplications.roots
    metadata.notificationBatchingInterval = 1
    NotificationCenter.default.addObserver(self, selector: #selector(applicationsChanged),
      name: .NSMetadataQueryDidUpdate, object: metadata)
    metadata.start()
    scan()
  }

  deinit {
    metadata.stop()
  }

  func windowWillReturnFieldEditor(_ sender: NSWindow, to client: Any?) -> Any? {
    (client as? NSTextField) === input ? editor : nil
  }

  @objc private func applicationsChanged() {
    lastScan = .distantPast
    if scanning { refreshAfterScan = true }
    else if panel.isVisible { scan() }
  }

  func update(_ rows: [QuickRow], revision: Int = 0) {
    // Dock progress and unread updates do not change search terms.
    guard catalogRevision != revision || workspace.count != rows.count || !zip(workspace, rows).allSatisfy({ item, row in
      item.id == row.id && item.title == row.title && item.icon == row.artwork && item.pinned == row.pinned && item.input == row.input
    }) else { return }
    catalogRevision = revision
    results.invalidateIcons()
    let original = LauncherRequest.resolve(input.stringValue, in: workspace)
    if inputs.request != nil {
      inputs.cancel()
      opening = false
    }
    let searchable = Set(rows.compactMap { row in row.input?.search == true ? row.id.split(separator: ":").dropFirst().first : nil })
    workspace = rows.map { row in
      let subtitle: String
      if let prefix = row.input?.prefix { subtitle = "输入 " + prefix + " 即时预览" }
      else if row.input != nil { subtitle = "快捷操作 · 可带入文字" }
      else if row.id.hasPrefix("action:") { subtitle = "快捷操作" }
      else if searchable.contains(row.id.dropFirst(4)) { subtitle = "方舟应用 · 可搜索内容" }
      else { subtitle = "方舟应用" }
      return LauncherItem(id: row.id, title: row.title,
        subtitle: subtitle,
        target: .workspace(row.id), aliases: [String(row.id.split(separator: ":").dropFirst().first ?? "")],
        icon: row.artwork, pinned: row.pinned, input: row.input)
    }
    if panel.isVisible {
      // Do not reinterpret an in-flight query as a new application or plugin
      // after an installation, revocation, or change of search permission.
      if original != LauncherRequest.resolve(input.stringValue, in: workspace) {
        replaceInput("")
      } else if let keyword = plugins.session?.keyword, plugins.library.reservedKeyword?(keyword) == true {
        replaceInput("")
      } else { refresh() }
    }
  }

  func panelSaveFailed() {
    if panel.isVisible, application.request != nil { application.saveFailed() }
  }

  func refreshApplicationPanel() {
    guard panel.isVisible, application.request != nil, !editor.hasMarkedText() else { return }
    refresh(force: true)
  }

  func activatePlugin(_ id: String) {
    if !panel.isVisible { toggle() }
    let plugin = plugins.availablePlugin(id)
    guard let keyword = plugin?.manifest.keywords.first(where: { plugins.library.reservedKeyword?($0) != true }) else {
      replaceInput("")
      results.message = plugin == nil ? "当前前台应用不符合插件触发条件" : "插件触发词与方舟应用重复，请修改后重新导入"
      results.replace([], preserve: false)
      fitResults()
      return
    }
    replaceInput(keyword + " ")
  }

  func refreshPlugins() {
    if panel.isVisible { replaceInput("") }
  }

  private func replaceInput(_ text: String, force: Bool = false) {
    panel.makeFirstResponder(input)
    input.stringValue = text
    (input.currentEditor() as? NSTextView)?.setSelectedRange(NSRange(location: text.utf16.count, length: 0))
    selectedByUser = false
    refresh(force: force)
  }

  func reset() {
    hide()
    plugins.select(owner: nil)
    workspace = []
    recent = []
    results.clear()
  }

  func toggle() {
    if panel.isVisible { hide(); return }
    generation += 1
    plugins.captureFrontmost()
    input.stringValue = ""
    selectedByUser = false
    let screen = NSScreen.screens.first { $0.frame.contains(NSEvent.mouseLocation) } ?? NSScreen.main
    guard let frame = screen?.visibleFrame else { return }
    maximumHeight = min(456, frame.height - 48)
    let width = min(660, frame.width - 32), height = maximumHeight
    panel.setFrame(NSRect(x: frame.midX - width / 2, y: frame.midY - height / 2,
                          width: width, height: height), display: false)
    if -lastScan.timeIntervalSinceNow > 30 { scan() }
    refresh()
    panel.makeKeyAndOrderFront(nil)
    panel.makeFirstResponder(input)
  }

  private func scan() {
    guard !scanning else { return }
    scanning = true
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      let items = LocalApplications.scan()
      DispatchQueue.main.async { [weak self] in
        guard let self else { return }
        self.scanning = false
        self.local = items
        self.lastScan = Date()
        if self.refreshAfterScan {
          self.refreshAfterScan = false
          self.scan()
        }
        if self.panel.isVisible && self.results.message != Self.launchError { self.refresh() }
      }
    }
  }

  private func hide() {
    generation += 1
    opening = false
    plugins.cancel()
    inputs.cancel()
    application.cancel()
    results.application = nil
    if panel.isVisible { panel.orderOut(nil) }
    if editor.hasMarkedText() { input.abortEditing() }
    input.stringValue = ""
    results.composing = false
    results.replace([], preserve: false)
  }

  func windowDidResignKey(_ notification: Notification) {
    if panel.isVisible && panel.attachedSheet == nil { hide() }
  }

  private func refresh(force: Bool = false) {
    // Marked text may filter local names, even during a catalog refresh. It
    // must never reach an app search provider, preview adapter or plugin.
    let composing = panel.firstResponder === editor && (editor.marking || editor.hasMarkedText())
    results.composing = composing
    let text = composing ? editor.string : input.stringValue
    let match = composing ? nil : LauncherRequest.resolve(text, in: workspace)
    if case .unique(let request) = match,
       let source = workspace.first(where: { $0.id == request.id })?.input, source.panel == true {
      plugins.cancel()
      if inputs.request != nil { inputs.cancel() }
      opening = false
      results.replace([], preserve: false)
      results.hint = ""
      results.application = application
      application.call = inputs.call
      application.present(request, name: source.name, implicit: source.pattern != nil, force: force)
      fitResults()
      return
    }
    if application.request != nil {
      application.cancel()
      results.application = nil
    }
    if case .unique(let request) = match,
       let source = workspace.first(where: { $0.id == request.id }) {
      plugins.cancel()
      if request != inputs.request { opening = false }
      inputs.present(request, source: source)
      return
    }
    if inputs.request != nil { inputs.cancel(); opening = false }
    results.inApplication = false
    results.hint = ""
    if case .ambiguous(let identifiers) = match {
      plugins.cancel()
      results.message = "名称重复，请用应用 ID 和空格指定目标（" + identifiers.prefix(3).joined(separator: "、") + "）"
      results.replace([], preserve: false)
      fitResults()
      return
    }
    if composing { plugins.cancel() }
    else if plugins.handle(text, window: panel) { return }
    let items = LauncherItem.search(text, in: workspace + plugins.items + local, recent: recent)
    results.message = items.isEmpty && composing ? "确认输入后继续" : items.isEmpty && scanning ? "正在查找本机应用…" : ""
    results.replace(items, preserve: selectedByUser)
    fitResults()
  }

  private func fitResults() {
    var rect = panel.frame
    let regular = 120 + CGFloat(max(1, results.items.count)) * 48
    let height = min(maximumHeight, results.application?.preferredHeight ?? results.plugin.map { $0.output == nil ? 218 : $0.preferredHeight } ?? regular)
    guard rect.height != height else { return }
    rect.origin.y = rect.maxY - height
    rect.size.height = height
    panel.setFrame(rect, display: true)
  }

  func controlTextDidChange(_ notification: Notification) {
    guard panel.isVisible, !editor.marking else { return }
    selectedByUser = false
    refresh()
  }

  func control(_ control: NSControl, textView: NSTextView, doCommandBy command: Selector) -> Bool {
    guard !textView.hasMarkedText() else { return false }
    if application.request != nil {
      switch command {
      case #selector(NSResponder.cancelOperation(_:)): replaceInput("")
      case #selector(NSResponder.moveUp(_:)): application.move(-1)
      case #selector(NSResponder.moveDown(_:)): application.move(1)
      case #selector(NSResponder.insertNewline(_:)): application.submit()
      case #selector(NSResponder.insertNewlineIgnoringFieldEditor(_:)): application.submit(alternate: true)
      default: return false
      }
      return true
    }
    if let session = plugins.session {
      if command == #selector(NSResponder.cancelOperation(_:)) { replaceInput(""); return true }
      if command == #selector(NSResponder.insertNewline(_:)) {
        session.submit()
        return true
      }
      return false
    }
    switch command {
    case #selector(NSResponder.moveUp(_:)), #selector(NSResponder.moveDown(_:)):
      selectedByUser = true
      results.move(command == #selector(NSResponder.moveDown(_:)) ? 1 : -1)
    case #selector(NSResponder.insertNewline(_:)):
      if !inputs.waitForPreview(), let id = results.selected { open(id) }
    case #selector(NSResponder.insertTab(_:)):
      if inputs.request != nil { return true }
      if let item = results.items.first(where: { $0.id == results.selected }) {
        if case .plugin(let id) = item.target { activatePlugin(id); return true }
        if let appID = item.applicationID, item.input != nil || item.id.hasPrefix("app:"),
           let provider = workspace.first(where: { $0.input != nil && $0.applicationID == appID }) {
          let keyword = item.title + " "
          if case .unique(let matched) = LauncherRequest.resolve(keyword, in: workspace), matched.id == provider.id {
            replaceInput(keyword)
          } else { replaceInput(appID + " ") }
          return true
        }
        input.stringValue = item.title
        textView.setSelectedRange(NSRange(location: item.title.utf16.count, length: 0))
        selectedByUser = true
        refresh()
      }
    case #selector(NSResponder.cancelOperation(_:)):
      if inputs.request != nil { replaceInput("") } else { hide() }
    default: return false
    }
    return true
  }

  private func open(_ id: String) {
    guard !opening, panel.isVisible, let item = results.items.first(where: { $0.id == id }) else { return }
    switch item.target {
    case .plugin(let plugin):
      remember(id)
      activatePlugin(plugin)
    case .draft(let key, let term):
      remember(key)
      hide()
      draft?(key, term)
    case .copy(let value):
      NSPasteboard.general.clearContents()
      if NSPasteboard.general.setString(value, forType: .string) { hide() }
      else { results.hint = "未能写入剪贴板" }
    case .content(let handle):
      opening = true
      results.hint = "正在打开…"
      inputs.open(handle) { [weak self] success in
        guard let self else { return }
        self.opening = false
        if success {
          self.hide()
          self.openContent?()
        }
      }
    case .workspace(let key):
      remember(id)
      hide()
      choose?(key)
    case .application(let url, let bundleID):
      guard LocalApplications.identifier(at: url) == bundleID else {
        unavailable()
        return
      }
      opening = true
      remember(id)
      let ticket = generation
      NSWorkspace.shared.openApplication(at: url, configuration: .init()) { [weak self] _, error in
        DispatchQueue.main.async {
          guard let self, ticket == self.generation else { return }
          self.opening = false
          if error != nil {
            self.recent.removeAll { $0 == id }
            self.unavailable()
            return
          }
          self.hide()
        }
      }
    }
  }

  private func remember(_ id: String) {
    recent = [id] + recent.filter { $0 != id }.prefix(7)
  }

  private static let launchError = "应用已移除或无法打开，请重新搜索"

  private func unavailable() {
    results.replace([], preserve: false)
    results.message = Self.launchError
    fitResults()
    scan()
  }
}
