import AppKit

/// Assign dedicated click targets without depending on application names or a guessed character width.
/// A secondary click on any visible field always opens the host menu, even with the icon turned off.
@available(macOS 12, *)
@MainActor
final class MenuStatusGroup: NSObject {
  struct Segment: Equatable {
    var entry: MenuPresentation.Entry?
    var value: MenuPresentation
  }

  private struct Installed {
    let item: NSStatusItem
    let display: MenuStatusDisplay
    var entry: MenuPresentation.Entry?
  }
  private let performance: MacPerformance
  private var installed: [Installed] = []
  var toggle: ((NSStatusBarButton, String?) -> Void)?
  var primaryButton: NSStatusBarButton? { installed.first?.item.button }

  init(performance: MacPerformance) { self.performance = performance }

  static func segments(_ value: MenuPresentation) -> [Segment] {
    var segments: [Segment] = []
    if value.icon {
      segments.append(.init(entry: nil, value: .empty))
    }
    for title in value.titles {
      let separate = title.standalone == true || title.metric != nil
      let entry = separate ? value.panels.first { $0.appId == title.appId } : nil
      if let last = segments.last, last.entry == entry {
        segments[segments.count - 1].value = .init(panels: [], selected: nil, icon: last.value.icon, titles: last.value.titles + [title])
      } else {
        segments.append(.init(entry: entry, value: .init(panels: [], selected: nil, icon: false, titles: [title])))
      }
    }
    return segments.isEmpty ? [.init(entry: nil, value: .empty)] : segments
  }

  func apply(_ value: MenuPresentation, enabled: Bool, force: Bool = false) {
    let segments = enabled ? Self.segments(value) : []
    while installed.count > segments.count {
      let old = installed.removeLast()
      old.display.apply(.empty, to: nil)
      NSStatusBar.system.removeStatusItem(old.item)
    }
    for (index, segment) in segments.enumerated() {
      if installed.count <= index {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        item.button?.target = self
        item.button?.action = #selector(pressed(_:))
        item.button?.sendAction(on: [.leftMouseUp, .rightMouseUp])
        installed.append(.init(item: item, display: MenuStatusDisplay(performance: performance)))
      }
      installed[index].entry = segment.entry
      let status = installed[index]
      status.item.button?.toolTip = segment.entry.map { $0.name + " · 右键打开方舟快捷中心" } ?? "方舟快捷中心"
      status.display.apply(segment.value, to: status.item, force: force)
    }
  }

  @objc private func pressed(_ sender: NSStatusBarButton) {
    let entry = installed.first { $0.item.button === sender }?.entry
    let right = NSApp.currentEvent?.type == .rightMouseUp || NSApp.currentEvent?.modifierFlags.contains(.control) == true
    toggle?(sender, right ? nil : entry?.id)
  }
}
