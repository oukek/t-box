import AppKit

/// Dedicated grab surface. Buttons, text selection and scrolling keep normal event routing.
@available(macOS 12, *)
final class PanelDragArea: NSView {
  var dragged: (() -> Void)?
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func mouseDown(with event: NSEvent) {
    window?.performDrag(with: event)
    dragged?()
  }
  override func resetCursorRects() {
    addCursorRect(bounds, cursor: .openHand)
  }
  override func hitTest(_ point: NSPoint) -> NSView? {
    super.hitTest(point) == nil ? nil : self
  }
}
