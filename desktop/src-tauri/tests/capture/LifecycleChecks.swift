import AppKit
import ScreenCaptureKit

@available(macOS 12.3, *)
@MainActor
func checkCaptureLifecycle() async throws {
  let owner = CaptureController()
  let key = "test-" + UUID().uuidString
  owner.select(owner: key)
  defer { owner.reset() }
  var copies = [Data]()
  let board = NSPasteboard.withUniqueName()
  defer { board.releaseGlobally() }
  owner.write = { data, type in
    copies.append(data)
    return CapturePasteboardWrite(to: board, data: data, type: type)
  }
  let image = drawMovieSource()
  let frame = CGRect(x: 70, y: 90, width: 641, height: 359)
  let display = CaptureDisplay(id: CGMainDisplayID(), frame: frame, visibleFrame: frame, pixels: image.extent.size)
  let target = WindowTarget(id: 1, rect: CGRect(x: 40, y: 32, width: 490, height: 260),
                            title: "测试窗口", bounds: frame, pid: getpid())
  let frozen = FrozenScreen(display: display, image: image, windows: [target])
  owner.present([frozen], live: true, intent: .color)
  let editor = owner.editors[0]
  // Re-entrancy must never start a second acquisition or silently discard edits.
  precondition(owner.raiseIfActive())
  precondition(owner.editors.count == 1 && owner.editors.first === editor)
  func event(_ code: UInt16, _ text: String, shift: Bool = false) -> NSEvent {
    NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: shift ? [.shift] : [],
      timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: editor.panel.windowNumber, context: nil,
      characters: text, charactersIgnoringModifiers: text, isARepeat: false, keyCode: code)!
  }
  editor.canvas.point = CGPoint(x: 140, y: 95)
  let expected = image.pixel(at: editor.canvas.point)!
  for (i, code) in [UInt16(18), 19, 20, 21].enumerated() {
    precondition(editor.key(event(code, "\(i + 1)", shift: true)))
    let format = CaptureColor.Format(rawValue: i)!
    precondition(copies.last == Data(expected.formatted(format).utf8) && owner.editors.count == 1)
  }
  precondition(editor.key(event(124, "")) && editor.canvas.point == CGPoint(x: 141, y: 95))
  precondition(editor.key(event(126, "", shift: true)) && editor.canvas.point == CGPoint(x: 141, y: 85))
  editor.perform(.window)
  let click = NSEvent.mouseEvent(with: .leftMouseDown, location: CGPoint(x: 105, y: 180), modifierFlags: [],
    timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: editor.panel.windowNumber, context: nil,
    eventNumber: 3, clickCount: 1, pressure: 1)!
  editor.canvas.mouseDown(with: click)
  precondition(editor.doc.state.window == target && editor.doc.selection == target.rect)
  editor.perform(.tool(.cover))
  _ = EditingGesture(at: CGPoint(x: 62, y: 56), document: editor.doc, pan: false)
    .finish(at: CGPoint(x: 186, y: 144), shift: false)
  let old = editor.doc.marks.first!
  var brush = old.style
  brush.brush = true
  editor.perform(.change(brush))
  precondition(editor.doc.marks.first == old && editor.doc.style.brush)
  editor.escape()
  editor.perform(.recognize(false))
  let model = editor.recognition!
  editor.perform(.undo)
  precondition(editor.recognition == nil && editor.doc.state.window == target)
  editor.perform(.redo)
  editor.perform(.copy)
  owner.select(owner: key + ".other")
  try await Task.sleep(nanoseconds: 450_000_000)
  precondition(editor.closed && model.result == nil && copies.count == 4 && owner.editors.isEmpty)
  owner.pin(image, at: CGRect(x: 50, y: 60, width: 31, height: 28))
  owner.pin(image, at: frame)
  precondition(owner.pins.count == 2 && owner.pins.values.allSatisfy { $0.frame.width >= 110 && $0.isVisible })
  owner.pins.values.first?.dismiss?()
  precondition(owner.pins.count == 1)
  owner.delay(5)
  precondition(owner.countdown?.remaining == 5)
  owner.countdown?.finish(false)
  precondition(owner.countdown == nil && owner.editors.isEmpty)
  owner.edit(CaptureImage.png(image)!, recognize: false)
  for _ in 0..<80 {
    if !owner.editors.isEmpty { break }
    try await Task.sleep(nanoseconds: 15_000_000)
  }
  guard let local = owner.editors.first else { throw CaptureFailure("图片编辑未打开") }
  precondition(!local.live && local.doc.selection == image.extent)
  local.perform(.record)
  precondition(!local.canvas.recordPreview && owner.activity == nil)
  local.perform(.reselect)
  precondition(local.doc.selection.isEmpty)
  owner.endEditing()
  let second = CaptureDisplay(id: 123, frame: frame.offsetBy(dx: 70, dy: 20),
    visibleFrame: frame.offsetBy(dx: 70, dy: 20), pixels: image.extent.size)
  owner.present([frozen, FrozenScreen(display: second, image: image, windows: [])], live: true, intent: .screenshot)
  let one = owner.editors.first { $0.canvas.active }!
  let two = owner.editors.first { !$0.canvas.active }!
  one.perform(.window)
  owner.activate(two)
  precondition(two.canvas.active && two.canvas.windowMode && two.intent == .window && !one.canvas.active)
  two.perform(.window)
  two.perform(.record)
  owner.activate(one)
  precondition(one.intent == .record && !one.canvas.windowMode && one.canvas.active)
  one.doc.selectArea(target.rect)
  owner.activate(two)
  precondition(one.canvas.active && !two.canvas.active && two.doc.selection.isEmpty)
  one.perform(.reselect)
  owner.activate(two)
  precondition(two.canvas.active && two.doc.selection.isEmpty)
  owner.reset()
  precondition(copies.count == 4 && owner.editors.isEmpty && owner.pins.isEmpty && owner.countdown == nil)
  print("lifecycle · re-entry, continuous colors, fine movement, window, mask style, stale OCR/copy, two pins, countdown and offline image passed")
}
