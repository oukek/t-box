import AppKit
import ScreenCaptureKit

@available(macOS 12.3, *)
@MainActor
private func editorFixture(_ fixture: URL?) -> CGImage {
  let note = fixture.flatMap { try? Data(contentsOf: $0) }.flatMap(CaptureImage.decode)
  return testImage(2320, 1480) { ctx in
    ctx.setFillColor(CaptureColor(0x163245).color.cgColor)
    ctx.fill(CGRect(x: 0, y: 0, width: 2320, height: 1480))
    let box = CGRect(x: 140, y: 92, width: 2040, height: 1296)
    ctx.addPath(CGPath(roundedRect: box, cornerWidth: 28, cornerHeight: 28, transform: nil))
    ctx.clip()
    ctx.setFillColor(CaptureColor(0xfafaf9).color.cgColor)
    ctx.fill(box)
    ctx.setFillColor(CaptureColor(0xe8ecef).color.cgColor)
    ctx.fill(CGRect(x: 140, y: 92, width: 2040, height: 62))
    for (i, color) in [0xf86357, 0xf8be45, 0x2dc954].enumerated() {
      ctx.setFillColor(CaptureColor(color).color.cgColor)
      ctx.fillEllipse(in: CGRect(x: 165 + i * 37, y: 111, width: 24, height: 24))
    }
    if let note {
      ctx.drawTopLeft(note, in: CGRect(x: 200, y: 156, width: 1920, height: 3780))
    } else {
      ctx.drawTopLeft(drawMovieSource(), in: CGRect(x: 200, y: 156, width: 1920, height: 1076))
    }
  }
}

@available(macOS 12.3, *)
@MainActor
private func picture(_ editor: CaptureEditor, _ directory: URL, _ name: String) async throws {
  editor.canvas.layoutSubtreeIfNeeded()
  try await pictureOfTestPanel(editor.panel, directory, name)
}

@available(macOS 12.3, *)
@MainActor
func pictureOfTestPanel(_ panel: CapturePanel, _ directory: URL, _ name: String) async throws {
  panel.displayIfNeeded()
  try await Task.sleep(nanoseconds: 170_000_000)
  let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
  guard let own = content.windows.first(where: {
    $0.windowID == panel.captureID && $0.owningApplication?.processID == getpid()
  }) else { throw CaptureFailure("测试界面不在可读取的窗口中") }
  let image = try await ScreenSource.capture(filter: SCContentFilter(desktopIndependentWindow: own),
    pixels: CGSize(width: panel.frame.width * 2, height: panel.frame.height * 2))
  try CaptureImage.png(image)!.write(to: directory.appendingPathComponent(name + ".png"))
}

@available(macOS 12.3, *)
@MainActor
func checkInterface(directory: URL, fixture: URL?) async throws {
  guard CGPreflightScreenCaptureAccess() else { print("SKIP · UI window capture not authorized"); return }
  try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
  let image = editorFixture(fixture)
  let owner = CaptureController()
  owner.select(owner: "test-" + UUID().uuidString)
  let frame = CGRect(x: 100, y: 90, width: 1160, height: 740)
  let display = CaptureDisplay(id: CGMainDisplayID(), frame: frame, visibleFrame: frame, pixels: image.extent.size)
  let frozen = FrozenScreen(display: display, image: image, windows: [])
  var copies = [Data]()
  let board = NSPasteboard.withUniqueName()
  defer { board.releaseGlobally() }
  owner.write = { data, type in
    copies.append(data)
    return CapturePasteboardWrite(to: board, data: data, type: type)
  }
  defer { owner.reset() }
  owner.present([frozen], live: true, intent: .screenshot)
  let editor = owner.editors[0]
  let doc = editor.doc
  func key(_ code: UInt16, _ chars: String, _ flags: NSEvent.ModifierFlags = []) -> NSEvent {
    NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: flags, timestamp: ProcessInfo.processInfo.systemUptime,
                     windowNumber: editor.panel.windowNumber, context: nil, characters: chars, charactersIgnoringModifiers: chars,
                     isARepeat: false, keyCode: code)!
  }
  func gesture(_ a: CGPoint, _ b: CGPoint) {
    func event(_ p: CGPoint, _ type: NSEvent.EventType) -> NSEvent {
      let v = doc.geometry.viewPoint(p)
      return NSEvent.mouseEvent(with: type, location: CGPoint(x: v.x, y: frame.height - v.y),
        modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: editor.panel.windowNumber,
        context: nil, eventNumber: 1, clickCount: 1, pressure: 1)!
    }
    editor.canvas.mouseDown(with: event(a, .leftMouseDown))
    editor.canvas.mouseDragged(with: event(b, .leftMouseDragged))
    editor.canvas.mouseUp(with: event(b, .leftMouseUp))
  }

  editor.canvas.point = CGPoint(x: 1465, y: 700)
  editor.canvas.needsDisplay = true
  try await picture(editor, directory, "01-color")
  gesture(CGPoint(x: 234, y: 183), CGPoint(x: 2086, y: 1235))
  precondition(doc.selection.width == 1852 && doc.selection.height == 1052)
  let noteKey = key(11, "b")
  guard editor.key(noteKey), doc.tool == .note, editor.accessory == nil else {
    throw CaptureFailure("圈注快捷键没有切换工具。tool=\(doc.tool) accessory=\(editor.accessoryKind) busy=\(editor.busy) gesture=\(editor.canvas.gesture != nil)")
  }
  gesture(CGPoint(x: 1139, y: 554), CGPoint(x: 1350, y: 700))
  guard let input = editor.annotation else {
    throw CaptureFailure("未开始圈注。selection=\(doc.selection) marks=\(doc.marks.count) pan=\(editor.space) active=\(editor.canvas.active) point=\(editor.canvas.point)")
  }
  input.insertText("日落前到达观景台", replacementRange: NSRange(location: NSNotFound, length: 0))
  try await picture(editor, directory, "09-typing")
  input.keyDown(with: key(36, "\r"))
  precondition(editor.annotation == nil && doc.marks.count == 1 && copies.isEmpty)
  editor.perform(.tool(.rectangle))
  gesture(CGPoint(x: 482, y: 1023), CGPoint(x: 680, y: 1093))
  precondition(doc.marks.count == 2)
  precondition(editor.toolbar.map { editor.canvas.bounds.contains($0.frame) } == true)
  try await picture(editor, directory, "02-markup")
  editor.perform(.style)
  try await picture(editor, directory, "03-style")
  editor.escape()
  editor.perform(.more)
  try await picture(editor, directory, "04-more")
  editor.escape()
  editor.perform(.record)
  precondition(editor.key(key(8, "c", .command)))
  precondition(editor.accessoryKind == "record" && !editor.busy && copies.isEmpty)
  try await picture(editor, directory, "05-record")
  let setup = editor.accessory!
  let header = CGPoint(x: setup.frame.minX + 40, y: setup.frame.minY + 20)
  precondition(setup.hitTest(header) === setup)
  precondition(setup.hitTest(CGPoint(x: setup.frame.maxX - 28, y: setup.frame.minY + 28)) !== setup)
  editor.escape()
  precondition(!editor.canvas.recordPreview)
  editor.perform(.settings)
  try await picture(editor, directory, "10-settings")
  editor.escape()
  editor.perform(.recognize(false))
  try await picture(editor, directory, "06-vision")
  if fixture != nil {
    for _ in 0..<150 {
      if editor.recognition?.result != nil { break }
      try await Task.sleep(nanoseconds: 50_000_000)
    }
    guard let text = editor.recognition?.text, text.contains("07:30"), text.contains("周末露营") else {
      throw CaptureFailure("测试图的中文标题或时间识别失败 \(editor.recognition?.text.prefix(64) ?? "")")
    }
    precondition(!text.contains("日落前到达观景台"))
    precondition(text.split(separator: "\n").contains { $0.contains("集合时间") && $0.contains("07:30") })
    try await picture(editor, directory, "14-vision-text")
    print("vision · fixture Chinese title and time passed, the added note is excluded")
  }
  editor.escape()
  editor.perform(.tool(.cover))
  gesture(CGPoint(x: 704, y: 1050), CGPoint(x: 976, y: 1135))
  editor.perform(.tool(.lens))
  gesture(CGPoint(x: 726, y: 1066), CGPoint(x: 926, y: 1120))
  try await picture(editor, directory, "07-lens")
  editor.perform(.undo)
  editor.perform(.redo)
  precondition(doc.marks.count == 4)
  // Hit the actual SwiftUI confirmation button with a new pointer sequence,
  // scoped to this test panel. A stale button must not block a fresh click.
  editor.canvas.layoutSubtreeIfNeeded()
  editor.panel.displayIfNeeded()
  guard let bar = editor.toolbar, !bar.isHidden else { throw CaptureFailure("框选后没有编辑栏") }
  let confirm = editor.canvas.convert(CGPoint(x: bar.frame.maxX - 48, y: bar.frame.midY), to: nil)
  for type in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
    let event = NSEvent.mouseEvent(with: type, location: confirm, modifierFlags: [],
      timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: editor.panel.windowNumber, context: nil,
      eventNumber: 2, clickCount: 1, pressure: 1)!
    editor.panel.sendEvent(event)
  }
  guard editor.busy else { throw CaptureFailure("点击确定未触发图片合成") }
  editor.perform(.copy)
  for _ in 0..<60 {
    if !copies.isEmpty && owner.editors.isEmpty { break }
    try await Task.sleep(nanoseconds: 50_000_000)
  }
  precondition(copies.count == 1 && owner.editors.isEmpty)
  precondition(board.data(forType: .png) == copies[0] && owner.thumbnail?.bytes == copies[0])
  let output = CaptureImage.decode(copies[0])!
  precondition(output.extent.size == doc.selection.size)
  precondition(output.pixel(at: CGPoint(x: 830, y: 1090).minus(doc.selection.origin)) == CaptureStyle.initial(.cover).color)
  try copies[0].write(to: directory.appendingPathComponent("08-copy.png"))
  precondition(owner.showPreferences())
  precondition(owner.message != nil)
  owner.message?.dismiss?()
  precondition(owner.message == nil)
  let controls = CapturePanel(frame: .zero, level: .popUpMenu)
  let model = RecordingControls()
  model.status.duration = 84
  model.status.frames = 2500
  model.status.bytes = 9_800_000
  model.status.remaining = 2800
  model.status.hasSystem = true
  model.status.hasMic = true
  model.status.systemLevel = 0.52
  model.status.microphoneLevel = 0.27
  controls.host(RecordingBar(model: model, options: MovieOptions(system: true, microphone: true)),
                centeredOn: frame.center, in: frame)
  controls.orderFrontRegardless()
  defer { controls.close() }
  try await pictureOfTestPanel(controls, directory, "11-controls")
  let selection = LiveSelection(editor)
  // Only inspect filter membership here. All actual screen reads in the tests
  // use desktopIndependentWindow and our process's window ID.
  _ = try await selection.filter(excluding: [controls.captureID], controls: controls.captureID)
  controls.orderOut(nil)
  for live in [true, false] {
    for width in [320, 380, 425, 510, 590, 680, 735, 740, 810, 850, 940, 960, 1024, 1440] {
      let toolbar = CaptureToolbar.host(fitting: CGFloat(width), doc: doc, live: live, send: { _ in })
      precondition(toolbar.fittingSize.width <= CGFloat(width))
    }
  }
  print("interface · 28 live and clipboard toolbar layouts, movable recording setup and blocked ⌘C passed")
  print("interface · capture, note, label Enter, toolbars, recording setup, cancel OCR, redaction, undo, redo, confirm click and one matching copy passed")
}
