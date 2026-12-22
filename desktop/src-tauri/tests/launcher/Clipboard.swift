import AppKit
import CryptoKit
import SQLite3

// Verify physical retention separately from the display query's LIMIT.
private func storedRows(_ file: URL) -> Int32 {
  var db: OpaquePointer?
  precondition(sqlite3_open_v2(file.path, &db, SQLITE_OPEN_READONLY, nil) == SQLITE_OK)
  defer { sqlite3_close(db) }
  sqlite3_busy_timeout(db, 1800)
  var statement: OpaquePointer?
  precondition(sqlite3_prepare_v2(db, "SELECT COUNT(*) FROM history", -1, &statement, nil) == SQLITE_OK)
  defer { sqlite3_finalize(statement) }
  precondition(sqlite3_step(statement) == SQLITE_ROW)
  return sqlite3_column_int(statement, 0)
}

@MainActor
func testClipboard(_ library: PluginLibrary, defaults: UserDefaults) async throws {
  let board = NSPasteboard.withUniqueName()
  defer { board.releaseGlobally() }
  let files = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: files) }
  let encryptionKey = SymmetricKey(size: .bits256)
  func makeHistory() -> ClipboardHistory {
    ClipboardHistory(board: board, defaults: defaults) { owner in
      ClipboardStore(account: owner, base: files, key: { encryptionKey })
    }
  }
  let history = makeHistory()
  history.select(owner: "test:alpha")
  defer { history.select(owner: nil) }
  func put(_ value: String) {
    board.clearContents()
    precondition(board.setString(value, forType: .string))
  }
  put("首次授权")
  history.poll()
  precondition(history.ready && !history.configured && !history.enabled && history.entries.isEmpty)
  history.search("")
  history.setEnabled(true)
  try await PluginTests.wait { history.current?.text == "首次授权" }
  put("应当排除")
  board.setData(Data(), forType: .init("org.nspasteboard.ConcealedType"))
  history.poll()
  put("临时剪贴板")
  board.setData(Data(), forType: .init("org.nspasteboard.TransientType"))
  history.poll()
  put(String(repeating: "A", count: 262_145))
  history.poll()
  precondition(history.entries.count == 1)
  for i in 0..<54 {
    let text = "example row \(i)"
    put(text)
    history.poll()
    try await PluginTests.wait { history.current?.text == text }
  }
  precondition(history.entries.count == 50 && history.entries.last?.text == "example row 4")
  put("example row 16")
  history.poll()
  try await PluginTests.wait { history.current?.text == "example row 16" }
  precondition(history.entries.count == 50 && history.current?.text == "example row 16")
  history.search("16")
  precondition(history.entries.count == 1)
  history.search("")
  history.setEnabled(false)
  put("暂停中")
  history.poll()
  precondition(!history.entries.contains { $0.text == "暂停中" })
  history.endSearch()
  let reopened = makeHistory()
  reopened.select(owner: "test:alpha")
  reopened.search("")
  try await PluginTests.wait { reopened.entries.count == 50 }
  precondition(!reopened.enabled && reopened.current?.text == "example row 16" && reopened.entries.last?.text == "example row 4")
  let saved = try FileManager.default.contentsOfDirectory(at: files, includingPropertiesForKeys: nil).first { $0.pathExtension == "sqlite" }!
  precondition(storedRows(saved) == 50)
  let contents = try Data(contentsOf: saved)
  precondition(contents.range(of: Data("example row".utf8)) == nil)
  reopened.remove(reopened.current!.id)
  try await PluginTests.wait { reopened.entries.count == 49 }
  precondition(storedRows(saved) == 49)
  reopened.remove()
  try await PluginTests.wait { reopened.entries.isEmpty }
  precondition(reopened.configured && !reopened.enabled && storedRows(saved) == 0)
  reopened.select(owner: nil)
  history.search("")
  history.setEnabled(true)
  precondition(history.configured && history.enabled)
  put("工作区")
  history.poll()
  try await PluginTests.wait { history.current?.text == "工作区" }
  let image = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 30, pixelsHigh: 18, bitsPerSample: 8,
    samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
  image.setColor(NSColor(deviceRed: 0.02, green: 0.9, blue: 0.8, alpha: 1), atX: 1, y: 1)
  let bytes = image.representation(using: .png, properties: [:])!
  func putImage() {
    board.clearContents()
    precondition(board.setData(bytes, forType: .png))
    history.poll()
  }
  putImage()
  try await PluginTests.wait { history.preview != nil }
  precondition(history.current?.detail == "30 × 18")
  let imageStore = try Data(contentsOf: saved)
  precondition(storedRows(saved) == 2 && imageStore.range(of: bytes) == nil)
  let launcher = LauncherController(worker: nil, library: library, clipboard: history)
  launcher.update([])
  launcher.inputs.call = { _, _, _, _ in fatalError("no clipboard data goes through the web bridge") }
  launcher.toggle()
  defer { launcher.reset() }
  guard let panel = NSApp.windows.first(where: { $0.isVisible && $0.title == "方舟快速启动" }),
        let editor = panel.firstResponder as? NSTextView, let field = editor.delegate as? NSTextField else { fatalError() }
  func type(_ s: String) {
    editor.insertText(s, replacementRange: NSRange(location: 0, length: editor.string.utf16.count))
  }
  for word in ["剪切板", "复制", "CLIPBOARD", "剪贴板 工作区"] {
    type(word)
    precondition(launcher.results.clipboard === history && launcher.plugins.session == nil)
  }
  try await PluginTests.wait { history.entries.count == 1 && history.current?.text == "工作区" }
  type("复制")
  func command(_ selector: Selector) { precondition(launcher.control(field, textView: editor, doCommandBy: selector)) }
  command(#selector(NSResponder.moveDown(_:)))
  precondition(history.current?.text == "工作区")
  command(#selector(NSResponder.moveUp(_:)))
  precondition(history.current?.type == NSPasteboard.PasteboardType.png.rawValue)
  put("不要复制成缩略图")
  command(#selector(NSResponder.insertNewline(_:)))
  try await PluginTests.wait { !panel.isVisible }
  precondition(board.data(forType: .png) == bytes && history.entries.isEmpty)
  launcher.toggle()
  type("复制 工作区")
  try await PluginTests.wait { history.current?.text == "工作区" }
  command(#selector(NSResponder.insertNewline(_:)))
  precondition(board.string(forType: .string) == "工作区" && !panel.isVisible)
  putImage()
  history.select(owner: "test:beta")
  try await Task.sleep(nanoseconds: 120_000_000)
  precondition(!history.enabled && history.entries.isEmpty)
  history.select(owner: "test:alpha")
  history.search("")
  try await PluginTests.wait { history.entries.count == 2 }
  precondition(history.enabled)
  put("新记录")
  try await PluginTests.wait { history.current?.text == "新记录" }
  let copiedAt = history.current!.date
  history.endSearch()
  // Trigger the native commands in one main-thread turn, before the next
  // pasteboard tick or any of the asynchronous database callbacks.
  launcher.toggle()
  put("刚刚复制")
  type("复制")
  precondition(history.loading)
  command(#selector(NSResponder.insertNewline(_:)))
  try await PluginTests.wait { !panel.isVisible }
  precondition(board.string(forType: .string) == "刚刚复制")
  launcher.toggle()
  type("剪切板")
  command(#selector(NSResponder.moveDown(_:)))
  command(#selector(NSResponder.insertNewline(_:)))
  try await PluginTests.wait { !panel.isVisible }
  precondition(board.string(forType: .string) == "新记录")
  history.search("")
  try await PluginTests.wait { !history.loading }
  precondition(history.entries.count == 4 && history.current?.text == "新记录" && history.current!.date > copiedAt)
  history.endSearch()
  launcher.toggle()
  putImage()
  put("图片之后复制的文字")
  type("复制")
  command(#selector(NSResponder.insertNewline(_:)))
  try await PluginTests.wait { !panel.isVisible }
  precondition(board.string(forType: .string) == "图片之后复制的文字" && storedRows(saved) == 5)
  history.search("")
  history.move(-9)
  history.copy()
  history.search("没有匹配")
  try await PluginTests.wait { !history.loading }
  precondition(history.entries.isEmpty && board.string(forType: .string) == "图片之后复制的文字")
  history.search("")
  history.remove()
  try await PluginTests.wait { history.entries.isEmpty }
  let line = Data("截图取字样本".utf8)
  precondition(history.writeCapture(line, as: .string)?.isCurrent == true)
  history.poll()
  try await PluginTests.wait { history.current?.text == "截图取字样本" }
  precondition(board.string(forType: .string) == "截图取字样本")
  let captureWrite = history.writeCapture(bytes, as: .png)
  precondition(captureWrite?.isCurrent == true && board.data(forType: .png) == bytes)
  history.poll()
  try await PluginTests.wait { history.preview != nil && history.entries.count == 2 }
  let change = board.changeCount
  var edits = [Bool]()
  history.openImage = { original, recognize in
    precondition(original == bytes)
    edits.append(recognize)
  }
  history.editImage(recognize: false)
  try await PluginTests.wait { edits == [false] }
  history.editImage(recognize: true)
  try await PluginTests.wait { edits == [false, true] }
  precondition(board.changeCount == change && storedRows(saved) == 2)
  history.setEnabled(false)
  precondition(history.writeCapture(Data("暂停后截图".utf8), as: .string)?.isCurrent == true)
  precondition(captureWrite?.isCurrent == false)
  precondition(history.writeCapture(bytes, as: .fileURL) == nil)
  history.setEnabled(true)
  history.poll()
  precondition(board.string(forType: .string) == "暂停后截图")
  history.editImage(recognize: true)
  history.select(owner: "test:beta")
  history.search("")
  try await Task.sleep(nanoseconds: 120_000_000)
  precondition(history.entries.isEmpty && edits == [false, true] && storedRows(saved) == 2)
  history.select(owner: "test:alpha")
  history.search("")
  try await PluginTests.wait { history.entries.count == 2 }
  history.remove()
  try await PluginTests.wait { history.entries.isEmpty }
  print("Capture clipboard · flat PNG and text, one history row, edit original, no write on open, pause and account switch passed")
  history.select(owner: nil)
  precondition(!history.ready && !history.configured)
  reopened.select(owner: "test:alpha")
  reopened.search("")
  try await Task.sleep(nanoseconds: 120_000_000)
  precondition(reopened.entries.isEmpty)
  reopened.select(owner: nil)
  print("Clipboard persistence, consent, filtering, 50-row eviction, original PNG, immediate arrows/Return, pause, timer and account cleanup passed")
}
