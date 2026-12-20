import AppKit
import CryptoKit

@available(macOS 12, *)
@MainActor
func waitForCapture(_ message: String, _ predicate: () -> Bool) async throws {
  for _ in 0..<250 {
    if predicate() { return }
    try await Task.sleep(nanoseconds: 24_000_000)
  }
  throw CaptureFailure(message)
}

@available(macOS 12, *)
@MainActor
func checkCaptureServices() async throws {
  let suite = "com.example.capture." + UUID().uuidString
  let defaults = UserDefaults(suiteName: suite)!
  let folder = FileManager.default.temporaryDirectory.appendingPathComponent(suite)
  defer { try? FileManager.default.removeItem(at: folder); defaults.removePersistentDomain(forName: suite) }
  let settings = CaptureSettings(owner: "capture-A", defaults: defaults)
  let key = SymmetricKey(size: .bits256)
  let store = ClipboardStore(account: settings.account, collection: .captures, base: folder, key: { key })
  let history = CaptureHistory(settings: settings, store: store)
  history.load()
  try await waitForCapture("empty storage") { !history.loading }
  precondition(!settings.history && settings.smart && settings.thumbnail)
  precondition(!FileManager.default.fileExists(atPath: folder.path))
  history.toggle()
  var last = Data()
  for i in 0...50 {
    let image = testImage(142, 76) { ctx in
      ctx.setFillColor(CaptureColor(0x321790 + i).color.cgColor)
      ctx.fill(CGRect(x: 0, y: 0, width: 142, height: 76))
    }
    last = CaptureImage.png(image)!
    history.record(last)
  }
  history.record(last)
  history.load()
  try await waitForCapture("storage reload") { !history.loading && history.preview != nil }
  precondition(history.rows.count == 50 && history.rows[0].text == nil)
  var read: Data?
  history.loadImage { read = $0 }
  try await waitForCapture("read selected data") { read != nil }
  precondition(read == last)
  history.query = "142"
  precondition(history.filtered.count == 50)
  history.query = ""
  history.editingName = "Private-Capture-Name"
  history.rename()
  try await waitForCapture("rename") { !history.loading }
  history.record(last)
  history.load()
  try await waitForCapture("duplicate must keep the renamed image") { !history.loading }
  precondition(history.rows.count == 50 && history.rows.first?.summary == "Private-Capture-Name")
  history.searchContents()
  precondition(history.scanning)
  history.searchContents()
  precondition(!history.scanning && history.scanned == 0)
  history.query = "private-capture"
  precondition(history.filtered.count == 1)
  let archive = try Data(contentsOf: folder.appendingPathComponent(settings.account + ".sqlite"))
  precondition(archive.range(of: Data("Private-Capture-Name".utf8)) == nil && archive.range(of: last) == nil)
  history.toggle()
  let other = CaptureSettings(owner: "capture-B", defaults: defaults)
  let separate = ClipboardStore(account: other.account, collection: .captures, base: folder, key: { key })
  let separateHistory = CaptureHistory(settings: other, store: separate)
  separateHistory.load()
  try await waitForCapture("separate account") { !separateHistory.loading }
  precondition(!other.history && separateHistory.rows.isEmpty)
  history.query = "absent"
  history.select(nil)
  history.remove(all: true)
  try await waitForCapture("delete all") { !history.loading }
  precondition(history.rows.isEmpty)
  history.clearSession()
  precondition(history.preview == nil && history.selected == nil && history.query.isEmpty)
  print("history · opt-in, encrypted title and image, dedup, 50 records, search, rename, two owners and clear from empty search passed")

  var calls = [(String, String, String)]()
  var respond: ((Any?) -> Void)?
  let service = CaptureTranslation { method, key, body, complete in
    calls.append((method, key, body))
    if method == "captureTranslation" { respond = complete }
  }
  service.source = "原文"
  service.check()
  precondition(calls.count == 1 && calls[0].2.isEmpty && service.busy)
  service.source = "编辑后的原文"
  respond?(["available": true])
  precondition(service.available && !service.busy && calls.count == 1)
  service.target = "en"
  service.translate()
  service.translate()
  let payload = try JSONSerialization.jsonObject(with: Data(calls[1].2.utf8)) as! [String: String]
  precondition(payload == ["text": service.source, "target": "en"] && calls.count == 2)
  respond?(["error":"unavailable"])
  service.translate()
  precondition(calls[1].1 == calls[2].1)
  respond?(["translation":"Reviewed source"])
  precondition(service.response == "Reviewed source")
  service.target = "ja"
  service.translate()
  precondition(calls[2].1 != calls[3].1 && service.response.isEmpty)
  service.cancel()
  respond?(["translation":"stale"])
  precondition(calls.last?.0 == "cancelTranslation" && service.response.isEmpty)
  service.translate()
  let retryKey = calls.last!.1
  respond?(["error":"unconfirmed"])
  precondition(service.status.contains("未重复提交"))
  service.translate()
  precondition(calls.last!.1 == retryKey)
  respond?(["error":"pending"])
  service.source = String(repeating: "字", count: 4001)
  precondition(!service.valid)
  print("translation · consent, edited text, duplicate clicks, same-key retry, target change and late response suppression passed")
}
