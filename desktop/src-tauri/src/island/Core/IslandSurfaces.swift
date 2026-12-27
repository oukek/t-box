import AppKit
import SwiftUI

@available(macOS 12, *)
@MainActor
final class IslandSurfaces {
  enum Badge: Equatable {
    case alert(IslandAlert), meeting, focus
    var symbol: String {
      switch self {
      case .alert(let item): return item.icon
      case .meeting: return "calendar"
      case .focus: return "timer"
      }
    }
    static func select(pending: IslandAlert?, meeting: Date?, focus: Bool, music: Bool, task: Bool) -> Badge? {
      if let pending, music || focus || task { return .alert(pending) }
      if let meeting, meeting.timeIntervalSinceNow < 900 { return .meeting }
      return focus && music ? .focus : nil
    }
  }
  let cap = IslandWindow(interactive: false)
  let body = IslandWindow(interactive: true)
  let bubble = IslandWindow(interactive: false)
  let crown = IslandTrackingView(.cap)
  let content = IslandTrackingView(.body)
  let dot = IslandTrackingView(.bubble)
  let geometry: IslandGeometry
  let model: IslandModel
  private var capWidth: CGFloat = 0
  private(set) var badge: Badge?
  private var span: CGFloat = 0
  private var dashboardSize = CGSize.zero
  var ids: Set<CGWindowID> {
    Set([body, cap, bubble].filter { $0.windowNumber > 0 }.map { CGWindowID($0.windowNumber) })
  }

  init(geometry: IslandGeometry, model: IslandModel) {
    self.geometry = geometry
    self.model = model
    cap.contentView = crown
    body.contentView = content
    bubble.contentView = dot
    span = freeSpan()
  }
  func hide() {
    for item in [cap, body, bubble] { item.orderOut(nil) }
    for view in [crown, content, dot] { view.clear() }
  }
  func contains(_ point: CGPoint, margin: CGFloat = 0) -> Bool {
    [cap, body, bubble].contains { window in
      guard window.isVisible, !window.ignoresMouseEvents else { return false }
      let rect = window.frame.insetBy(dx: -margin, dy: -margin)
      return point.x >= rect.minX && point.x <= rect.maxX && point.y >= rect.minY && point.y <= rect.maxY
    }
  }

  func menuGeometryChanged() { span = freeSpan() }

  /// Avoid obscuring known menu extras. If there is no room, keep only the physical camera.
  private func freeSpan() -> CGFloat {
    let display = CGDisplayBounds(geometry.display)
    let mid = geometry.cutout.midX - geometry.screen.minX + display.minX
    let radius = geometry.cutout.width / 2
    let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    let own = ids
    var space: CGFloat = 100
    for row in list {
      if let id = row[kCGWindowNumber as String] as? CGWindowID, own.contains(id) { continue }
      guard let level = row[kCGWindowLayer as String] as? Int, level >= Int(NSWindow.Level.statusBar.rawValue),
        let raw = row[kCGWindowBounds as String] as? [String: Any], let bounds = CGRect(dictionaryRepresentation: raw as CFDictionary),
        bounds.width < display.width / 2, bounds.height <= geometry.cutout.height + 10,
        abs(bounds.minY - display.minY) <= 3 else { continue }
      let room = max(bounds.minX - mid, mid - bounds.maxX) - radius
      if room >= -1 { space = min(space, max(0, room - 4)) }
    }
    return space
  }

  func renderCap() {
    if model.page == .home, dashboardSize != .zero, dashboardSize != model.layout.size { present(from: .home, to: .home) }
    // Keep the hit target under the pointer while the glance opens. Shrinking the
    // wings or removing a badge here would cause a mouse-exit/re-enter loop.
    let passive = model.page == .rest || model.page == .glance
    let show = passive && model.preferences.activities
    let live = model.activities
    let current = (passive && model.volume != nil) || (show && (model.music.track?.playing == true ||
      live.focus != nil || live.live.tasks.contains(where: \.active) || live.pending != nil || model.mini != nil))
    let wings: CGFloat = current && span >= 30 ? 30 : 0
    let frame = geometry.hotZone(wings: wings)
    if !cap.isVisible || abs(frame.width - capWidth) > 0.1 {
      capWidth = frame.width
      cap.setFrame(frame, display: false)
      crown.host(IslandCrown(model: model, width: wings), size: frame.size)
      cap.orderFrontRegardless()
    }
    let old = badge
    let reduced = model.preferences.reduceMotion || NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    if show && model.preferences.showSecondary && span >= wings + 28 {
      badge = .select(pending: live.pending, meeting: live.meeting?.start, focus: live.focus != nil,
                      music: model.music.track?.playing == true, task: live.live.tasks.contains(where: \.active))
    } else { badge = nil }
    if let badge {
      let size = min(22, geometry.cutout.height - 3)
      let rect = CGRect(x: floor(frame.minX - size - 5), y: floor(geometry.cutout.midY - size / 2), width: size, height: size)
      if !bubble.isVisible || old != badge || bubble.frame != rect {
        bubble.setFrame(rect, display: false)
        dot.host(Image(systemName: badge.symbol).foregroundColor(IslandColor.mint).font(.system(size: 12))
          .frame(width: size, height: size).background(Circle().fill(Color.black)), size: rect.size)
        bubble.ignoresMouseEvents = false
        bubble.orderFrontRegardless()
        if old == nil { dot.showBadge(true, reduced: reduced) }
      }
    } else if old != nil {
      bubble.ignoresMouseEvents = true
      dot.showBadge(false, reduced: reduced) { [weak self] in self?.bubble.orderOut(nil) }
    }
  }

  func present(from old: IslandPage, to next: IslandPage) {
    dashboardSize = next == .home ? model.layout.size : .zero
    let reduced = model.preferences.reduceMotion || NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    let duration = IslandTiming.duration(from: old, to: next, reduced: reduced)
    let oldSize = body.isVisible ? content.visibleSize : .zero
    let target = geometry.panelFrame(next, layout: model.layout)
    let neck = geometry.cutout.size
    if next == .rest {
      body.ignoresMouseEvents = true
      body.resignKey()
      content.reveal(from: oldSize, to: .zero, neck: neck, duration: duration, reduced: reduced) { [weak self] in
        self?.body.orderOut(nil)
        self?.content.clear(reusing: true)
      }
      return
    }
    body.ignoresMouseEvents = false
    let interim = CGSize(width: max(oldSize.width, target.width), height: max(oldSize.height, target.height))
    let envelope = CGRect(x: round(geometry.cutout.midX - interim.width / 2),
                          y: geometry.screen.maxY - interim.height, width: interim.width, height: interim.height)
    body.setFrame(envelope, display: false)
    content.host(IslandRoot(model: model, page: next, cameraHeight: neck.height), size: target.size)
    body.orderFrontRegardless()
    if next == .glance {
      // Preserve active media controls and secondary badges above the black fill.
      for overlay in [cap, bubble] where overlay.isVisible {
        overlay.order(.above, relativeTo: body.windowNumber)
      }
    }
    if next.pinned { body.makeKey() }
    content.reveal(from: oldSize, to: target.size, neck: neck, duration: duration, reduced: reduced) { [weak self] in
      guard let self, self.model.page == next else { return }
      if self.body.frame.size != target.size {
        self.body.setFrame(target, display: false)
        self.content.hosted?.frame = self.content.bounds
        self.content.reveal(from: target.size, to: target.size, neck: neck, duration: 0, reduced: false) {}
      }
      self.body.invalidateShadow()
    }
  }

  static func dropTarget(at point: CGPoint, in rect: CGRect) -> IslandDrop? {
    let area = rect.insetBy(dx: 18 + IslandPage.shoulder, dy: 14)
    guard area.contains(point), point.y <= rect.maxY - 52 else { return nil }
    let width = (area.width - 20) / 3
    for (i, target) in IslandDrop.allCases.enumerated() {
      let x = area.minX + CGFloat(i) * (width + 10)
      if point.x >= x, point.x <= x + width { return target }
    }
    return nil
  }
}
