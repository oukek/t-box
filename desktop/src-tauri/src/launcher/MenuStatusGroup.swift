import AppKit

/// One draggable menu item. Field targets follow the same measurements used to draw it.
@available(macOS 12, *)
@MainActor
final class MenuStatusGroup: NSObject {
  private let display: MenuStatusDisplay
  private var item: NSStatusItem?
  private var presentation = MenuPresentation.empty
  var toggle: ((NSStatusBarButton, String?, NSRect) -> Void)?
  var primaryButton: NSStatusBarButton? { item?.button }

  init(performance: MacPerformance) { display = MenuStatusDisplay(performance: performance) }

  func apply(_ value: MenuPresentation, enabled: Bool, force: Bool = false) {
    guard enabled else {
      display.apply(.empty, to: nil)
      if let item { NSStatusBar.system.removeStatusItem(item) }
      item = nil
      presentation = .empty
      return
    }
    if item == nil {
      let status = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
      status.button?.target = self
      status.button?.action = #selector(pressed(_:))
      status.button?.sendAction(on: [.leftMouseUp, .rightMouseUp])
      status.button?.toolTip = "方舟快捷中心"
      item = status
    }
    presentation = value
    display.apply(value, to: item, force: force)
  }

  func target(at point: CGPoint?, in bounds: CGRect) -> (entry: String?, anchor: CGRect) {
    guard let point else { return (nil, bounds) }
    let regions = display.regions(in: bounds)
    guard let index = regions.firstIndex(where: { $0.contains(point) }) else {
      return (nil, CGRect(x: bounds.minX, y: bounds.minY,
                          width: (regions.first?.minX ?? bounds.maxX) - bounds.minX, height: bounds.height))
    }
    let title = presentation.titles[index]
    let separate = title.standalone == true || title.metric != nil
    let entry = separate ? presentation.panels.first { $0.appId == title.appId } : nil
    return (entry?.id, regions[index])
  }

  @objc private func pressed(_ sender: NSStatusBarButton) {
    var point: CGPoint?
    if let event = NSApp.currentEvent, event.type == .leftMouseUp, !event.modifierFlags.contains(.control) {
      point = sender.convert(event.locationInWindow, from: nil)
    }
    let hit = target(at: point, in: sender.bounds)
    toggle?(sender, hit.entry, hit.anchor)
  }
}
