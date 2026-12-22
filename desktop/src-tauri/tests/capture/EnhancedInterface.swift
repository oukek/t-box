import AppKit
import CryptoKit

private func exampleSheet() -> CGImage {
  testImage(1440, 820) { ctx in
    ctx.setFillColor(CaptureColor(0xf8fafb).color.cgColor)
    ctx.fill(CGRect(x: 0, y: 0, width: 1440, height: 820))
    NSGraphicsContext.saveGraphicsState()
    defer { NSGraphicsContext.restoreGraphicsState() }
    NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: true)
    func label(_ text: String, x: CGFloat, y: CGFloat, bold: Bool = false) {
      (text as NSString).draw(at: CGPoint(x: x, y: y), withAttributes: [.font: NSFont.systemFont(ofSize: bold ? 39 : 31,
        weight: bold ? .semibold : .regular), .foregroundColor: CaptureColor(0x142841).color])
    }
    label("活动物资清单", x: 90, y: 68, bold: true)
    let rows = [["物品", "数量", "单价"], ["帐篷", "2", "200.00"], ["折叠椅", "5", "28.00"], ["手电筒", "3", "15.00"]]
    for (i, row) in rows.enumerated() {
      let y = CGFloat(180 + 90 * i)
      ctx.setFillColor(CaptureColor(i == 0 ? 0xd0e8ee : i % 2 == 0 ? 0xe8eef2 : 0xffffff).color.cgColor)
      ctx.fill(CGRect(x: 84, y: y, width: 1268, height: 90))
      for j in 0..<3 { label(row[j], x: CGFloat(120 + j * 476), y: y + 23) }
    }
    label("138 0000 0000", x: 96, y: 642)
    label("test@example.org", x: 660, y: 642)
  }
}

@available(macOS 12.3, *)
@MainActor
func checkEnhancedInterface(directory: URL) async throws {
  guard CGPreflightScreenCaptureAccess() else { return }
  let owner = CaptureController(), image = exampleSheet()
  let key = "private-fixture-" + UUID().uuidString
  owner.select(owner: key)
  var copies = [Data](), requests = [String]()
  let board = NSPasteboard.withUniqueName()
  defer { board.releaseGlobally() }
  owner.write = { data, type in
    copies.append(data)
    return CapturePasteboardWrite(to: board, data: data, type: type)
  }
  owner.translation = { method, _, text, submit in
    if method == "captureTranslation" {
      requests.append(text)
      if text.isEmpty { submit(["available": true]) }
      else { submit(["translation": "Event supplies\nTent  2  200.00\nFolding chair  5  28.00\nFlashlight  3  15.00"]) }
    }
  }
  defer { owner.reset() }
  let frame = CGRect(x: 90, y: 65, width: 1160, height: 740)
  let display = CaptureDisplay(id: CGMainDisplayID(), frame: frame, visibleFrame: frame, pixels: image.extent.size)
  owner.present([FrozenScreen(display: display, image: image, windows: [])], live: false, intent: .screenshot)
  let editor = owner.editors[0]
  editor.perform(.size)
  try await pictureOfTestPanel(editor.panel, directory, "15-size")
  editor.escape()
  editor.perform(.document(.protect))
  try await waitForCapture("redaction recognition") { editor.review?.loading == false }
  guard let model = editor.review, model.chosen.contains(where: { $0.kind == .phone }),
        model.chosen.contains(where: { $0.kind == .email }) else {
    throw CaptureFailure("未识别出测试图中的手机号和邮箱。\(editor.reader.page.text)")
  }
  let outside = NSEvent.mouseEvent(with: .leftMouseDown, location: CGPoint(x: 78, y: 111), modifierFlags: [],
    timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: editor.panel.windowNumber, context: nil,
    eventNumber: 2, clickCount: 1, pressure: 1)!
  editor.perform(.copy)
  editor.beginGesture(outside)
  precondition(editor.review === model && editor.toolbar?.isHidden == true && !editor.busy && copies.isEmpty)
  try await pictureOfTestPanel(editor.panel, directory, "16-redactions")
  model.redact(model.chosen)
  precondition(editor.review == nil && editor.doc.privacy.count >= 2 && editor.toolbar?.isHidden == false)
  editor.perform(.recognize(false))
  try await waitForCapture("OCR after hiding private rows") { editor.recognition?.result != nil }
  guard let ocr = editor.recognition else { throw CaptureFailure("取字面板不可用") }
  precondition(!ocr.text.contains("example") && !ocr.text.contains("138") && ocr.text.contains("物资"))
  ocr.text = "活动物资清单\n帐篷  2  200.00\n折叠椅  5  28.00\n手电筒  3  15.00"
  ocr.tool?(.translate)
  guard let translation = editor.review?.translation, translation.available else { throw CaptureFailure("译文面板不可用") }
  precondition(requests == [""] && translation.source == ocr.text)
  translation.target = "en"
  translation.translate()
  precondition(requests.count == 2 && !requests[1].contains("138") && translation.response.contains("supplies"))
  try await pictureOfTestPanel(editor.panel, directory, "17-translate")
  editor.escape()
  editor.perform(.document(.table))
  try await waitForCapture("table recognition") { editor.review?.loading == false }
  guard let table = editor.review, table.cells.count >= 4, table.cells.allSatisfy({ $0.count == 3 }),
        table.cells.suffix(3).map({ $0[1] }) == ["2", "5", "3"], table.cells[0][1].isEmpty else {
    throw CaptureFailure("未识别出测试表格：\(editor.review?.cells ?? [])")
  }
  try await pictureOfTestPanel(editor.panel, directory, "18-table")
  try CaptureSpreadsheet.workbook(table.cells).write(to: directory.appendingPathComponent("vision-table.xlsx"))
  editor.escape()
  // Neither the first pass nor the small-digit recovery may reintroduce a hidden cell.
  let prior = editor.doc.state
  editor.doc.redact([SensitiveRegion(kind: .phone, rect: CGRect(x: 580, y: 368, width: 62, height: 70))])
  editor.perform(.recognize(false))
  try await waitForCapture("masked cell OCR") { editor.recognition?.result != nil }
  editor.recognition?.tool?(.table)
  try await waitForCapture("masked cell table") { editor.review?.loading == false }
  guard let hidden = editor.review, hidden.cells.suffix(3).map({ $0[1] }) == ["2", "", "3"] else {
    throw CaptureFailure("遮挡数字后表格内容不符：\(editor.review?.cells ?? [])")
  }
  editor.escape()
  editor.doc.undo()
  precondition(editor.doc.state == prior)
  editor.perform(.compose(.frame))
  try await waitForCapture("beautify preview") { editor.composition?.ready == true }
  guard let session = editor.composition else { throw CaptureFailure("美化面板不可用") }
  try await pictureOfTestPanel(editor.panel, directory, "19-frame")
  let img = drawMovieSource()
  session.append([CompositionItem(image: img, name: "活动照片.png")])
  session.design.gap = 24
  session.tab = .layout
  session.move(1, by: -1)
  editor.perform(.save)
  editor.beginGesture(outside)
  precondition(editor.composition === session && owner.savePanel == nil && session.items[0].name == "活动照片.png")
  try await waitForCapture("collage preview") { session.ready }
  try await pictureOfTestPanel(editor.panel, directory, "20-collage")
  session.tab = .format
  session.format = .jpeg
  try await pictureOfTestPanel(editor.panel, directory, "21-format")
  if CommandLine.arguments.contains("--save-panel") {
    session.submit(.save)
    try await waitForCapture("JPEG save panel") { owner.savePanel?.isVisible == true }
    precondition(owner.savePanel?.allowedContentTypes == [.jpeg])
    owner.savePanel?.cancel(nil)
    try await waitForCapture("return to collage after cancelling save") { owner.savePanel == nil && editor.panel.isVisible }
    precondition(editor.composition === session && session.ready && copies.isEmpty)
    session.add()
    try await waitForCapture("image open panel") { owner.savePanel?.isVisible == true }
    precondition(owner.savePanel is NSOpenPanel)
    owner.savePanel?.cancel(nil)
    try await waitForCapture("return to collage after cancelling import") { owner.savePanel == nil && editor.panel.isVisible }
    precondition(session.items.count == 2 && editor.doc.state == prior)
  }
  session.close()
  precondition(editor.composition == nil && editor.doc.state == prior)
  editor.perform(.compose(.frame))
  try await waitForCapture("restored image") { editor.composition?.ready == true }
  editor.composition?.submit(.edit)
  try await waitForCapture("edit decorated output") { editor.closed && owner.editors.first?.doc.image.width == image.width + 128 }
  let merged = owner.editors.first!
  precondition(merged.doc.marks.isEmpty && merged.doc.image.pixel(at: CGPoint(x: 211, y: 723)) == CaptureStyle.initial(.cover).color)
  merged.perform(.copy)
  try await waitForCapture("copy and floating preview") { owner.thumbnail != nil }
  precondition(copies.count == 1 && owner.thumbnail?.bytes == copies[0])
  let png = copies[0]
  try png.write(to: directory.appendingPathComponent("22-final.png"))
  try await pictureOfTestPanel(owner.thumbnail!, directory, "23-thumbnail")
  owner.thumbnail?.use?(.edit)
  try await waitForCapture("reopen final image") { owner.editors.first != nil }
  precondition(owner.thumbnail == nil && owner.editors[0].doc.image.extent == merged.doc.image.extent)
  owner.endEditing()
  let folder = FileManager.default.temporaryDirectory.appendingPathComponent(key)
  let defaults = UserDefaults(suiteName: key)!
  defer { try? FileManager.default.removeItem(at: folder); defaults.removePersistentDomain(forName: key) }
  let settings = CaptureSettings(owner: key, defaults: defaults)
  settings.history = true
  let encryptionKey = SymmetricKey(size: .bits256)
  let storage = ClipboardStore(account: settings.account, collection: .captures, base: folder, key: { encryptionKey })
  let history = CaptureHistory(settings: settings, store: storage)
  owner.history = history
  history.record(png)
  history.record(CaptureImage.png(img)!)
  owner.begin(.history)
  try await waitForCapture("history previews") { history.rows.count == 2 && history.preview != nil }
  history.select(history.rows[1].id)
  history.editingName = "活动物资清单"
  history.rename()
  try await waitForCapture("history rename") { !history.loading && history.preview != nil }
  precondition(history.scanned == 0)
  history.query = "手电筒"
  precondition(history.filtered.isEmpty)
  history.searchContents()
  try await waitForCapture("local image text search") { !history.scanning && history.scanned == 2 }
  guard history.filtered.count == 1 && history.filtered.first?.summary == "活动物资清单" else {
    throw CaptureFailure("截图内文字未能在本机找到")
  }
  history.query = "test@example.org"
  precondition(history.filtered.isEmpty)
  history.query = "手电筒"
  try await waitForCapture("final history preview") {
    history.filtered.count == 1 && history.selected == history.filtered[0].id && history.preview != nil
  }
  try await pictureOfTestPanel(owner.message!, directory, "24-history")
  owner.message?.dismiss?()
  precondition(history.rows.isEmpty && history.preview == nil && history.scanned == 0 && !history.scanning)
  owner.pin(img, at: frame.insetBy(dx: 320, dy: 210))
  owner.pin(img, at: CGRect(x: 50, y: 60, width: 30, height: 30))
  owner.pins.values.first?.act(.hide)
  owner.managePins(.pins)
  precondition(owner.pins.values.allSatisfy(\.isVisible))
  owner.managePins(.passthrough)
  precondition(owner.pins.values.allSatisfy(\.ignoresMouseEvents))
  owner.managePins(.passthrough)
  precondition(!owner.pins.values.contains(where: \.ignoresMouseEvents))
  owner.completed(png, on: display, showPreview: true)
  owner.select(owner: key + "-other")
  precondition(owner.thumbnail == nil && owner.pins.isEmpty && owner.history !== history && owner.message == nil)
  print("enhanced UI · real Vision redaction and table, edited translation using a stub, composition cancel/merge, thumbnail, history and pin cleanup passed")
}
