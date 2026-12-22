import AppKit

/// Exercise the real editor, a generated frame and a private pasteboard. No
/// screen recording access, global shortcut or general clipboard is needed.
@available(macOS 12.3, *)
@MainActor
func checkCaptureConfirmation() async throws {
  let owner = CaptureController()
  let board = NSPasteboard.withUniqueName()
  let key = "capture-confirmation-" + UUID().uuidString
  owner.select(owner: key)
  defer { owner.reset(); board.releaseGlobally() }
  let size = CGSize(width: 800, height: 500)
  let frame = CGRect(origin: .zero, size: size)
  let display = CaptureDisplay(id: CGMainDisplayID(), frame: frame, visibleFrame: frame, pixels: size)
  let image = testImage(800, 500) { context in
    context.setFillColor(CaptureColor(0x134d6c).color.cgColor)
    context.fill(frame)
  }
  let window = WindowTarget(id: 1, rect: CGRect(x: 95, y: 80, width: 480, height: 320),
                            title: "测试窗口", bounds: frame, pid: getpid())
  let frozen = FrozenScreen(display: display, image: image, windows: [window])
  var writes = 0, refuse = false
  owner.write = { data, type in
    writes += 1
    guard !refuse else { return nil }
    return CapturePasteboardWrite(to: board, data: data, type: type)
  }
  board.setString("原内容", forType: .string)
  let change = board.changeCount
  func freshEditor() -> CaptureEditor {
    let editor = CaptureEditor(frozen: frozen, live: true, intent: .screenshot, settings: owner.settings!)
    owner.editors = [editor]
    editor.delegate = owner
    editor.canvas.active = true
    editor.panel.makeFirstResponder(editor.canvas)
    editor.updateBar()
    return editor
  }
  var e = freshEditor()
  var stamp = ProcessInfo.processInfo.systemUptime
  func drag(from a: CGPoint, to b: CGPoint, control: Bool) {
    func mouse(_ type: NSEvent.EventType, _ p: CGPoint) -> NSEvent {
      stamp += 0.01
      return NSEvent.mouseEvent(with: type, location: CGPoint(x: p.x, y: size.height - p.y),
        modifierFlags: control ? .control : [], timestamp: stamp, windowNumber: e.panel.windowNumber,
        context: nil, eventNumber: 1, clickCount: 1, pressure: 1)!
    }
    e.canvas.mouseDown(with: mouse(.leftMouseDown, a))
    e.canvas.mouseDragged(with: mouse(.leftMouseDragged, b))
    precondition(e.canvas.gesture != nil && e.toolbar == nil)
    e.canvas.mouseUp(with: mouse(.leftMouseUp, b))
    precondition(e.canvas.gesture == nil && e.toolbar?.isHidden == false)
    precondition(e.canvas.safe.contains(e.toolbar!.frame) && e.doc.selection == CGRect(between: a, and: b))
  }
  func keyEvent(_ code: UInt16, _ value: String, _ flags: NSEvent.ModifierFlags = [],
                after: Double = 0.02) -> NSEvent {
    NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: flags, timestamp: stamp + after,
      windowNumber: e.panel.windowNumber, context: nil, characters: value,
      charactersIgnoringModifiers: value, isARepeat: false, keyCode: code)!
  }
  let start = CGPoint(x: 38, y: 32)
  let end = CGPoint(x: 712, y: 478)
  for i in 0..<12 {
    if i > 0 { e.perform(.reselect) }
    _ = e.key(keyEvent(0, "a", .control))
    let to = i.isMultiple(of: 2) ? end : CGPoint(x: 650, y: 277)
    let reverse = i.isMultiple(of: 3)
    drag(from: reverse ? to : start, to: reverse ? start : to, control: i.isMultiple(of: 4))
    // The releasing click, a stale Return and a posted copy shortcut cannot
    // confirm the new selection. Both AppKit key entry points consume it.
    precondition(e.key(keyEvent(36, "\r", after: -0.02)))
    precondition(e.panel.performKeyEquivalent(with: keyEvent(8, "c", .command)))
    precondition(e.key(keyEvent(8, "c", [.command, .control])))
    precondition(e.toolbar != nil && !e.busy && !e.closed && owner.thumbnail == nil)
  }
  precondition(writes == 0 && board.changeCount == change && board.string(forType: .string) == "原内容")
  e.perform(.tool(.rectangle))
  _ = EditingGesture(at: CGPoint(x: 60, y: 78), document: e.doc, pan: false)
    .finish(at: CGPoint(x: 151, y: 165), shift: false)
  let marked = e.doc.state
  precondition(marked.marks.count == 1)
  precondition(e.key(keyEvent(36, "\r")) && e.busy)
  try await waitForCapture("PNG publication") { writes == 1 }
  precondition(e.busy && !e.closed && owner.thumbnail == nil && board.data(forType: .png) != nil)
  board.clearContents()
  board.setString("其他应用的新内容", forType: .string)
  try await waitForCapture("replaced clipboard") { e.accessoryKind == "retry" }
  precondition(writes == 1 && owner.thumbnail == nil && !e.closed && e.doc.state == marked)
  precondition(board.string(forType: .string) == "其他应用的新内容")
  refuse = true
  e.perform(.copy)
  try await waitForCapture("failed write") { writes == 2 && e.accessoryKind == "retry" }
  precondition(!e.closed && e.doc.state == marked && owner.thumbnail == nil)
  refuse = false
  e.perform(.copy)
  e.perform(.copy)
  try await waitForCapture("retry confirmation") { owner.thumbnail != nil }
  precondition(writes == 3 && e.closed && board.data(forType: .png) == owner.thumbnail?.bytes)
  let result = CaptureImage.decode(board.data(forType: .png)!)!
  precondition(result.extent.size == marked.selection.size)
  owner.hideThumbnail()

  e = freshEditor()
  drag(from: start, to: end, control: true)
  precondition(e.pointerSelection.acceptsCopy(keyEvent(8, "c", .command, after: 1)))
  // Model the source metadata without injecting events into the system.
  let posted = keyEvent(8, "c", .command).cgEvent!
  posted.setIntegerValueField(.eventSourceStateID, value: Int64(CGEventSourceStateID.hidSystemState.rawValue))
  precondition(e.panel.performKeyEquivalent(with: NSEvent(cgEvent: posted)!) && !e.busy)
  let physical = keyEvent(8, "c", .command).cgEvent!
  physical.setIntegerValueField(.eventSourceUnixProcessID, value: 0)
  precondition(e.panel.performKeyEquivalent(with: NSEvent(cgEvent: physical)!) && e.busy)
  try await waitForCapture("immediate deliberate Cmd-C") { owner.thumbnail != nil }
  precondition(writes == 4 && e.closed && board.data(forType: .png) == owner.thumbnail?.bytes)
  owner.hideThumbnail()
  e = freshEditor()
  e.perform(.window)
  for type in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
    stamp += 1
    let click = NSEvent.mouseEvent(with: type, location: CGPoint(x: 260, y: 210), modifierFlags: [],
      timestamp: stamp, windowNumber: e.panel.windowNumber, context: nil, eventNumber: 8, clickCount: 1, pressure: 1)!
    if type == .leftMouseDown { e.canvas.mouseDown(with: click) }
    else { e.canvas.mouseUp(with: click) }
  }
  precondition(e.doc.state.window == window && e.toolbar?.isHidden == false)
  precondition(e.panel.performKeyEquivalent(with: keyEvent(8, "c", .command)))
  precondition(!e.busy && !e.closed && owner.thumbnail == nil && writes == 4)
  e.perform(.reselect)
  drag(from: start, to: end, control: false)
  let original = e.doc.state
  e.perform(.compose(.frame))
  try await waitForCapture("composition ready") { e.composition?.ready == true }
  guard let session = e.composition else { throw CaptureFailure("未打开美化面板") }
  session.submit(.copy)
  try await waitForCapture("composition receipt") { writes == 5 }
  board.clearContents()
  board.setString("外部更新", forType: .string)
  try await waitForCapture("composition interrupted") { session.ready && !session.error.isEmpty }
  precondition(!e.busy && e.composition === session && !e.closed && owner.thumbnail == nil)
  session.submit(.copy)
  try await waitForCapture("receipt before leaving composition") { writes == 6 }
  session.close()
  try await waitForCapture("discarded composition receipt") { !e.busy }
  precondition(e.composition == nil && !e.closed && e.doc.state == original && owner.thumbnail == nil)
  precondition(e.key(keyEvent(76, "\r")))
  try await waitForCapture("receipt before owner change") { writes == 7 }
  owner.select(owner: key + "-other")
  try await Task.sleep(nanoseconds: 200_000_000)
  precondition(owner.editors.isEmpty && e.closed && owner.thumbnail == nil && writes == 7)
  print("confirmation · 12 mixed drags, Ctrl-A, held window click, stray copy, stale Return, explicit Cmd-C, failed/replaced clipboard, retry, single preview, composition exit and account change passed")
}
