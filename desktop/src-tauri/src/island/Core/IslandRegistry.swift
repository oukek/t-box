import AppKit
import SwiftUI

/// Native capabilities supply views. Apps and sandboxed plugins supply data through
/// their existing, independently permissioned panel sessions.
@available(macOS 12, *)
@MainActor
struct IslandContribution {
  let module: IslandModule
  let render: (IslandModel, Bool) -> AnyView
  init<V: View>(
    _ id: String, _ title: String, _ icon: String,
    @ViewBuilder _ make: @escaping (IslandModel, Bool) -> V
  ) {
    module = IslandModule("native." + id, title, icon)
    render = { AnyView(make($0, $1)) }
  }
}

@available(macOS 12, *)
@MainActor
final class IslandRegistry {
  private(set) var native = [IslandContribution]()
  weak var plugins: LauncherPlugins?
  weak var window: NSWindow?
  var frontmost: String?
  var translation: TranslationRequest?
  var combine: (([URL]) -> Void)?
  var editImage: ((Data, Bool) -> Void)?
  private var running = [String: PluginSession]()
  private var inputs = [String: String]()
  func register(_ entry: IslandContribution) {
    guard !native.contains(where: { $0.module.id == entry.module.id }) else { return }
    native.append(entry)
  }
  var installed: [InstalledPlugin] {
    guard let library = plugins?.library else { return [] }
    return library.plugins.filter {
      $0.enabled && $0.id != library.development?.plugin.id && $0.manifest.island != nil
        && $0.manifest.matches(frontmost)
    }
  }
  var catalog: [IslandModule] {
    native.map(\.module)
      + installed.map {
        IslandModule(
          $0.shortcutID, $0.manifest.island?.label ?? $0.manifest.name, "puzzlepiece.extension")
      }
  }
  func result(_ key: String) -> String? { running[key]?.output?.view.text }
  func stop() {
    running.values.forEach { $0.cancel() }
    running.removeAll()
    inputs.removeAll()
  }
  func retain(_ keys: [String], model: IslandModel) {
    let wanted = installed.filter { keys.contains($0.shortcutID) }.prefix(6)
    for key in Array(running.keys) where !wanted.contains(where: { $0.shortcutID == key }) {
      running.removeValue(forKey: key)?.cancel()
      inputs[key] = nil
    }
    guard let plugins else { return }
    for item in wanted {
      let key = item.shortcutID
      let query = model.page == .detail(key) ? model.detailQuery : ""
      if running[key] != nil && inputs[key] == query { continue }
      running[key]?.cancel()
      let session = PluginSession(
        item, query: query, library: plugins.library, runner: plugins.runner.independent())
      inputs[key] = query
      running[key] = session
      session.window = window
      session.permissions = { [weak model, weak plugins] in
        model?.move(.rest)
        plugins?.manager.show(permissionsFor: item.id)
      }
      session.finish = { [weak model, weak session, weak self] type, value in
        guard let model, let session, self?.running[key] === session else { return }
        if type == .fill {
          model.move(.detail(key))
          model.detailQuery = String(value.prefix(4096))
          model.refreshOverview()
          model.objectWillChange.send()
        } else if type == .open {
          guard value.range(of: #"^[\w.-]{1,80}$"#, options: .regularExpression) != nil else {
            return
          }
          model.move(.rest)
          model.choose?("app:" + value)
        } else if type == .close {
          model.move(.rest)
        }
      }
      session.start()
    }
  }
  func view(_ key: String, model: IslandModel, compact: Bool) -> AnyView? {
    if let entry = native.first(where: { $0.module.id == key }) {
      return entry.render(model, compact)
    }
    guard let item = installed.first(where: { $0.shortcutID == key }) else { return nil }
    if let session = running[key], !compact || item.manifest.ui == nil {
      return AnyView(
        PluginView(session: session, previewing: compact).id(ObjectIdentifier(session)))
    }
    return AnyView(
      IslandButton("打开" + item.manifest.name, "puzzlepiece.extension") { model.activate(key) })
  }
}

@available(macOS 12, *)
extension IslandModel {
  var mini: IslandMini? {
    for key in columns {
      if let item = sessions.provider(key: key)?.mini { return item }
      if key.hasPrefix("plugin:"),
        let item = extensions.installed.first(where: { $0.shortcutID == key })?.manifest.island?
          .mini
      {
        return item
      }
    }
    return nil
  }
  func reloadExtensions() {
    if case .detail(let key) = page, key.hasPrefix("plugin:") { move(.home) }
    extensions.stop()
    refreshOverview()
    objectWillChange.send()
  }
  func receivers(_ text: String) -> [IslandModule] {
    guard !text.isEmpty else { return [] }
    let kinds = IslandText.kinds(text)
    return catalog.filter { module in
      let types =
        sessions.provider(key: module.id)?.accepts ?? extensions.installed.first(where: {
          $0.shortcutID == module.id
        })?.manifest.island?.accepts ?? []
      return !kinds.isDisjoint(with: types)
    }
  }
  func deliver(_ text: String, to id: String) {
    guard usable, receivers(text).contains(where: { $0.id == id }) else { return }
    guard text.utf16.count <= (id.hasPrefix("plugin:") ? 4096 : 2000) else {
      notify("文字超过此面板的输入上限")
      return
    }
    if source(id)?.role == .notes && draftNote != nil {
      notify("请先处理未保存的速记")
      return
    }
    detailQuery = text
    move(.detail(id))
  }
}
