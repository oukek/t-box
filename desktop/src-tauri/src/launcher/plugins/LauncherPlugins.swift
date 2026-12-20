import AppKit

@available(macOS 12, *)
@MainActor
final class LauncherPlugins {
  let library: PluginLibrary
  lazy var manager = PluginManager(library: library)
  let runner: PluginRunner
  private(set) var frontmost: String?
  private var current: String?
  private(set) var session: PluginSession?
  var onRender: ((PluginSession?) -> Void)?
  var onFinish: ((PluginAction.Kind, String) -> Void)?
  var onChange: (() -> Void)?

  init(runner: PluginRunner, library: PluginLibrary) {
    self.library = library
    self.runner = runner
    library.developmentReloaded = { [weak self] in
      guard let self, let session = self.session, let development = session.development,
            self.library.development === development, let text = self.current else { return }
      let window = session.window
      self.cancel()
      // Only repeat the search. Never replay an action, a file selection,
      // a pending Return or a network confirmation after reloading code.
      if let window { _ = self.handle(text, window: window) }
    }
    library.changed = { [weak self] in
      self?.cancel()
      self?.onChange?()
    }
  }

  var commands: [[String: Any]] {
    library.plugins.map { item in
      ["id": item.shortcutID, "title": "插件 · " + item.manifest.name,
       "disabled": !item.enabled || item.id == library.development?.plugin.id]
    }
  }

  func select(owner: String?) {
    cancel()
    manager.dismiss()
    library.select(owner: owner)
    frontmost = nil
  }

  func captureFrontmost() {
    frontmost = NSWorkspace.shared.frontmostApplication?.bundleIdentifier
  }

  var available: [InstalledPlugin] {
    let development = library.development
    var items = library.plugins.filter { $0.id != development?.plugin.id }
    if let development { items.insert(development.plugin, at: 0) }
    return items.filter { $0.enabled && $0.manifest.matches(frontmost) }
  }

  private func development(for plugin: InstalledPlugin) -> PluginDevelopment? {
    guard let active = library.development, active.plugin.id == plugin.id else { return nil }
    return active
  }

  func availablePlugin(_ launchID: String) -> InstalledPlugin? {
    available.first { (development(for: $0)?.launchID ?? $0.id) == launchID }
  }

  var items: [LauncherItem] {
    available.map { item in
      let dev = development(for: item)
      let id = dev?.launchID ?? item.id
      return LauncherItem(id: dev?.launchID ?? item.shortcutID, title: item.manifest.name,
                          subtitle: (dev == nil ? "插件 · " : "开发模式 · ") + item.manifest.keyword,
                          target: .plugin(id), aliases: item.manifest.keywords,
                          previewId: item.previewOnSelect ? id : nil)
    }
  }

  // Selection may follow a fuzzy match. Never send unscoped search text to a plugin.
  func preview(_ id: String, window: NSWindow) -> Bool {
    guard let plugin = availablePlugin(id), plugin.previewOnSelect,
      let word = plugin.manifest.keywords.first(where: { library.reservedKeyword?($0) != true }) else {
      cancel()
      return false
    }
    return handle(word + " ", window: window)
  }

  func handle(_ text: String, window: NSWindow, cancelIfUnmatched: Bool = true) -> Bool {
    let parts = text.drop(while: \.isWhitespace).split(maxSplits: 1, omittingEmptySubsequences: false, whereSeparator: \.isWhitespace)
    guard parts.count == 2, let plugin = available.first(where: { plugin in
      plugin.manifest.keywords.contains { $0.caseInsensitiveCompare(String(parts[0])) == .orderedSame }
    }) else {
      if cancelIfUnmatched { cancel() }
      return false
    }
    if current == text { return true }
    cancel()
    current = text
    let query = String(parts[1])
    let active = PluginSession(plugin, query: query, library: library, runner: runner,
                               keyword: String(parts[0]), development: development(for: plugin))
    active.window = window
    active.resized = { [weak self, weak active] in
      guard let self, let active, self.session === active else { return }
      self.onRender?(active)
    }
    active.finish = { [weak self, weak active] type, value in
      guard let self, let active, self.session === active else { return }
      self.onFinish?(type, value)
    }
    active.permissions = { [weak self, weak active] in
      guard let self, let active, self.session === active else { return }
      self.onFinish?(.close, "")
      self.manager.show(permissionsFor: active.development?.launchID ?? plugin.id)
    }
    session = active
    onRender?(active)
    active.start()
    return true
  }

  func cancel() {
    current = nil
    guard let active = session else { return }
    session = nil
    active.cancel()
    onRender?(nil)
  }
}
