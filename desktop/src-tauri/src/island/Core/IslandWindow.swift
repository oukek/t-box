import AppKit
import SwiftUI

@available(macOS 12, *)
@MainActor
final class IslandWindow: NSPanel {
  private let acceptsKeys: Bool
  var escape: (() -> Void)?
  var specialKey: ((NSEvent) -> Bool)?
  var pressed: ((NSEvent) -> Bool)?
  override var canBecomeKey: Bool { acceptsKeys }
  override var canBecomeMain: Bool { false }
  init(interactive: Bool) {
    acceptsKeys = interactive
    super.init(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    isReleasedWhenClosed = false
    collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle, .transient]
    level = .init(rawValue: NSWindow.Level.statusBar.rawValue + 1)
    backgroundColor = .clear
    isOpaque = false
    hasShadow = interactive
    hidesOnDeactivate = false
    isMovable = false
    animationBehavior = .none
    sharingType = .none
    acceptsMouseMovedEvents = true
    appearance = NSAppearance(named: .darkAqua)
    title = interactive ? "方舟灵动岛" : "方舟活动"
  }

  override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }
  override func cancelOperation(_ sender: Any?) { escape?() }

  override func sendEvent(_ event: NSEvent) {
    if event.type == .keyDown {
      let marked = (firstResponder as? NSTextView)?.hasMarkedText() == true
      if !marked, event.keyCode == 53 { escape?(); return }
      if !marked, specialKey?(event) == true { return }
    }
    if event.type == .leftMouseDown || event.type == .rightMouseDown {
      if pressed?(event) == true { return }
    }
    super.sendEvent(event)
  }
}

/// The only permanent tracking window is the area of the physical cutout. Never put
/// a wide transparent window across the menu bar. Tracking continues on the panel below.
@available(macOS 12, *)
@MainActor
final class IslandTrackingView: NSView {
  enum Area { case cap, body, bubble }
  let area: Area
  private var tracking: NSTrackingArea?
  var pointer: ((Bool) -> Void)?
  var dragging: ((NSPoint, Bool) -> IslandDrop?)?
  var exited: (() -> Void)?
  var dropped: (([URL], IslandDrop) -> Void)?
  private(set) var hosted: NSHostingView<AnyView>?
  private let maskLayer = CAShapeLayer()
  private var animationID = UUID()

  init(_ area: Area) {
    self.area = area
    super.init(frame: .zero)
    wantsLayer = true
    registerForDraggedTypes([.fileURL])
    if area == .body {
      layer?.backgroundColor = NSColor(calibratedWhite: 0.044, alpha: 1).cgColor
      layer?.mask = maskLayer
    }
  }
  required init?(coder: NSCoder) { nil }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    if let tracking { removeTrackingArea(tracking) }
    let area = NSTrackingArea(rect: .zero, options: [.inVisibleRect, .activeAlways, .mouseEnteredAndExited, .enabledDuringMouseDrag],
                              owner: self, userInfo: nil)
    addTrackingArea(area)
    tracking = area
  }
  override func mouseEntered(with event: NSEvent) { pointer?(true) }
  override func mouseExited(with event: NSEvent) { pointer?(false) }

  private func target(_ info: NSDraggingInfo, entering: Bool) -> IslandDrop? {
    guard info.draggingSourceOperationMask.contains(.copy),
      info.draggingPasteboard.availableType(from: [.fileURL]) != nil,
      let window else { return nil }
    return dragging?(window.convertPoint(toScreen: info.draggingLocation), entering)
  }
  override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
    target(sender, entering: true) != nil ? .copy : []
  }
  override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation {
    target(sender, entering: false) != nil ? .copy : []
  }
  override func draggingExited(_ sender: NSDraggingInfo?) { exited?() }
  override func prepareForDragOperation(_ sender: NSDraggingInfo) -> Bool { target(sender, entering: false) != nil }
  override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
    guard let target = target(sender, entering: false),
      let urls = sender.draggingPasteboard.readObjects(forClasses: [NSURL.self],
        options: [.urlReadingFileURLsOnly: true]) as? [URL], !urls.isEmpty else { exited?(); return false }
    dropped?(urls, target)
    return true
  }

  func host<V: View>(_ view: V, size: CGSize) {
    let content = AnyView(view.preferredColorScheme(.dark).environment(\.colorScheme, .dark)
      .frame(width: size.width, height: size.height).clipped())
    let host: NSHostingView<AnyView>
    if let hosted { host = hosted; host.rootView = content }
    else {
      host = NSHostingView(rootView: content)
      if #available(macOS 13, *) { host.sizingOptions = [] }
      if #available(macOS 14, *) { host.safeAreaRegions = [] }
      host.wantsLayer = true
      hosted = host
      addSubview(host)
    }
    host.frame = CGRect(x: (bounds.width - size.width) / 2, y: bounds.height - size.height, width: size.width, height: size.height)
  }

  func clear(reusing: Bool = false) {
    animationID = UUID()
    if reusing, let hosted {
      // Release editors, observation and content immediately. Reuse only an empty host
      // for the next hover so rapid reversals don't repeatedly allocate a subtree.
      hosted.rootView = AnyView(EmptyView())
      hosted.layoutSubtreeIfNeeded()
    } else {
      hosted?.removeFromSuperview()
      hosted = nil
    }
    maskLayer.removeAllAnimations()
    maskLayer.path = nil
  }

  var visibleSize: CGSize {
    guard maskLayer.animation(forKey: "island") != nil,
      let path = maskLayer.presentation()?.path else { return bounds.size }
    return path.boundingBoxOfPath.size
  }

  func showBadge(_ visible: Bool, reduced: Bool, completion: @escaping () -> Void = {}) {
    guard let layer = hosted?.layer else { completion(); return }
    let ticket = UUID()
    animationID = ticket
    let opacity = CABasicAnimation(keyPath: "opacity")
    opacity.fromValue = layer.animation(forKey: "badge") != nil ? layer.presentation()?.opacity : (visible ? 0 : 1)
    opacity.toValue = visible ? 1 : 0
    let group = CAAnimationGroup()
    group.duration = reduced ? 0.08 : visible ? 0.21 : 0.15
    group.timingFunction = CAMediaTimingFunction(name: visible ? .easeOut : .easeIn)
    group.animations = [opacity]
    if !reduced {
      let shift = CABasicAnimation(keyPath: "transform.translation.x")
      shift.fromValue = visible ? 12 : 0
      shift.toValue = visible ? 0 : 12
      group.animations?.append(shift)
    }
    group.animations?.forEach { $0.duration = group.duration }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    layer.opacity = visible ? 1 : 0
    layer.add(group, forKey: "badge")
    CATransaction.commit()
    DispatchQueue.main.asyncAfter(deadline: .now() + group.duration) { [weak self] in
      if self?.animationID == ticket { completion() }
    }
  }

  /// Shape is evaluated in the final content's coordinate space. The text is never scaled.
  static func silhouette(_ size: CGSize, in bounds: CGRect, neck: CGFloat) -> CGPath {
    let w = max(1, size.width)
    let h = max(1, size.height)
    let left = bounds.midX - w / 2, right = bounds.midX + w / 2
    let top = bounds.maxY, bottom = top - h
    let radius = min(23, h * 0.37)
    let seam = max(0, min(13, (w - neck) / 4, h * 0.24))
    let a = bounds.midX - min(neck, w) / 2, b = bounds.midX + min(neck, w) / 2
    let path = CGMutablePath()
    path.move(to: CGPoint(x: a, y: top))
    path.addLine(to: CGPoint(x: b, y: top))
    path.addCurve(to: CGPoint(x: b + seam, y: top - seam), control1: CGPoint(x: b, y: top - seam * 0.66),
                  control2: CGPoint(x: b + seam * 0.34, y: top - seam))
    path.addLine(to: CGPoint(x: right - radius, y: top - seam))
    path.addCurve(to: CGPoint(x: right, y: top - seam - radius), control1: CGPoint(x: right - radius * 0.36, y: top - seam),
                  control2: CGPoint(x: right, y: top - seam - radius * 0.36))
    path.addLine(to: CGPoint(x: right, y: bottom + radius))
    path.addCurve(to: CGPoint(x: right - radius, y: bottom), control1: CGPoint(x: right, y: bottom + radius * 0.36),
                  control2: CGPoint(x: right - radius * 0.36, y: bottom))
    path.addLine(to: CGPoint(x: left + radius, y: bottom))
    path.addCurve(to: CGPoint(x: left, y: bottom + radius), control1: CGPoint(x: left + radius * 0.36, y: bottom),
                  control2: CGPoint(x: left, y: bottom + radius * 0.36))
    path.addLine(to: CGPoint(x: left, y: top - seam - radius))
    path.addCurve(to: CGPoint(x: left + radius, y: top - seam), control1: CGPoint(x: left, y: top - seam - radius * 0.36),
                  control2: CGPoint(x: left + radius * 0.36, y: top - seam))
    path.addLine(to: CGPoint(x: a - seam, y: top - seam))
    path.addCurve(to: CGPoint(x: a, y: top), control1: CGPoint(x: a - seam * 0.34, y: top - seam),
                  control2: CGPoint(x: a, y: top - seam * 0.66))
    path.closeSubpath()
    return path
  }

  func reveal(from old: CGSize, to next: CGSize, neck: CGFloat, duration: TimeInterval,
              reduced: Bool, done: @escaping () -> Void) {
    let ticket = UUID()
    animationID = ticket
    let closing = next == .zero
    let end = closing ? CGSize(width: neck, height: 1) : next
    let start = old == .zero ? CGSize(width: neck, height: 1) : old
    let from = Self.silhouette(start, in: bounds, neck: neck)
    let to = Self.silhouette(end, in: bounds, neck: neck)
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    maskLayer.frame = bounds
    maskLayer.removeAllAnimations()
    maskLayer.path = reduced && closing ? from : to
    if !reduced, duration > 0 {
      let shape = CABasicAnimation(keyPath: "path")
      shape.fromValue = from
      shape.toValue = to
      shape.timingFunction = CAMediaTimingFunction(controlPoints: 0.2, 0.78, 0.22, 1)
      shape.duration = duration
      maskLayer.add(shape, forKey: "island")
    }
    let fadeLayer = reduced ? layer : hosted?.layer
    let reversing = fadeLayer?.animation(forKey: "islandContent") != nil
    let currentOpacity = reversing ? fadeLayer?.presentation()?.opacity : nil
    for target in [layer, hosted?.layer] {
      target?.removeAnimation(forKey: "islandContent")
      target?.opacity = (closing && target === fadeLayer) ? 0 : 1
    }
    if duration > 0 {
      let fade = CABasicAnimation(keyPath: "opacity")
      fade.fromValue = currentOpacity ?? (closing ? 1 : 0)
      fade.toValue = closing ? 0 : 1
      fade.duration = duration * (reduced ? 1 : closing ? 0.52 : 0.76)
      fade.beginTime = CACurrentMediaTime() + (closing || reduced || reversing ? 0 : duration * 0.21)
      fade.fillMode = .backwards
      fadeLayer?.add(fade, forKey: "islandContent")
    }
    CATransaction.commit()
    if duration == 0 { done() }
    else {
      DispatchQueue.main.asyncAfter(deadline: .now() + duration) { [weak self] in
        if self?.animationID == ticket { done() }
      }
    }
  }
}
