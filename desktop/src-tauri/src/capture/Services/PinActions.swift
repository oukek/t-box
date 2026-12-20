import SwiftUI

@available(macOS 12, *)
extension CaptureController {
  /// These remain reachable from the launcher and hotkeys when every pin ignores mouse events.
  func managePins(_ command: CaptureShortcut) {
    guard !pins.isEmpty else {
      if !raiseIfActive() { showMessage(title: "暂无贴图", detail: "框选截图后按 Y 可将图片置顶。") }
      return
    }
    if command == .passthrough {
      let enabled = !pins.values.contains { $0.ignoresMouseEvents }
      for pin in pins.values { pin.setPassThrough(enabled) }
    } else if pins.values.allSatisfy({ $0.isVisible }) {
      for pin in pins.values { pin.orderOut(nil) }
    } else {
      for pin in pins.values { pin.setPassThrough(false); pin.orderFrontRegardless() }
    }
  }
}

@available(macOS 12, *)
struct PinDragArea: NSViewRepresentable {
  let doubleClick: () -> Void
  func makeNSView(context: Context) -> DragView {
    let view = DragView()
    view.doubleClick = doubleClick
    return view
  }
  func updateNSView(_ view: DragView, context: Context) {}
  final class DragView: NSView {
    var doubleClick: (() -> Void)?
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) {
      if event.clickCount == 2 { doubleClick?() }
      else { window?.performDrag(with: event) }
    }
    override func resetCursorRects() { addCursorRect(bounds, cursor: .openHand) }
  }
}
