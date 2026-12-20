import SwiftUI

/// Deliberately separate database, consent and Keychain entry from clipboard history.
/// Its input is only a finalized export; neither the screen nor an undo stack is accepted.
@available(macOS 12, *)
@MainActor
final class CaptureHistory: ObservableObject {
  typealias Entry = ClipboardStore.Entry
  let settings: CaptureSettings
  private let store: ClipboardStore
  private var generation = 0
  private var imageRequest = 0
  private let textReader = ScreenRecognition()
  private var searchGeneration = 0
  private var textByImage = [Data: String]()
  @Published private(set) var scanning = false
  @Published private(set) var scanned = 0
  @Published var rows: [Entry] = []
  @Published var query = ""
  @Published var selected: Data?
  @Published var preview: NSImage?
  @Published var message = ""
  @Published var enabled: Bool
  @Published var loading = false
  @Published var failed = false
  @Published var confirmation = false
  @Published var editingName: String?
  private var warning = ""

  init(settings: CaptureSettings, store: ClipboardStore? = nil) {
    self.settings = settings
    self.store = store ?? ClipboardStore(account: settings.account, collection: .captures)
    enabled = settings.history
  }

  static func date(_ value: Date) -> String {
    let date = DateFormatter()
    date.dateFormat = "yyyy-MM-dd HH:mm:ss"
    return date.string(from: value)
  }

  var filtered: [Entry] {
    let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
    return term.isEmpty ? rows : rows.filter {
      [$0.summary, $0.detail, Self.date($0.date), textByImage[$0.id] ?? ""]
        .joined(separator: " ").localizedCaseInsensitiveContains(term)
    }
  }

  func record(_ data: Data) {
    guard settings.history else { return }
    guard data.count <= ClipboardStore.maxImage else {
      warning = "有图片超过 12 MB，未加入历史。"
      return
    }
    let ticket = generation
    ClipboardStore.queue.async { [weak self, store] in
      do { _ = try store.record(data, type: "capture.png") }
      catch {
        DispatchQueue.main.async { [weak self] in
          guard let self, ticket == self.generation else { return }
          self.warning = "部分截图未能写入本机历史，请检查钥匙串和磁盘空间。"
        }
      }
    }
  }

  func clearSession() {
    stopTextSearch()
    textByImage.removeAll()
    scanned = 0
    generation &+= 1
    imageRequest &+= 1
    selected = nil
    editingName = nil
    confirmation = false
    query = ""
    preview = nil
    rows = []
    loading = false
    message = ""
  }

  func load() {
    enabled = settings.history
    reload { _ in }
  }

  func toggle() {
    settings.history.toggle()
    enabled = settings.history
  }

  func remove(all: Bool) {
    confirmation = false
    if all {
      guard !rows.isEmpty else { return }
      reload { try $0.remove() }
    } else if let selected { reload { try $0.remove(selected) } }
  }

  func rename() {
    guard let entry = rows.first(where: { $0.id == selected }),
      let name = editingName?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty else { return }
    editingName = nil
    reload { try $0.rename(entry, title: name) }
  }

  private func reload(_ mutation: @escaping (ClipboardStore) throws -> Void) {
    stopTextSearch()
    generation &+= 1
    let ticket = generation
    loading = true
    failed = false
    message = warning
    warning = ""
    ClipboardStore.queue.async { [weak self, store] in
      let result = Result { try mutation(store); return try store.recent() }
      DispatchQueue.main.async { [weak self] in
        guard let self, self.generation == ticket else { return }
        self.loading = false
        switch result {
        case .success(let items):
          self.rows = items
          let ids = Set(items.map(\.id))
          self.textByImage = self.textByImage.filter { ids.contains($0.key) }
          self.scanned = self.textByImage.count
          self.select(self.filtered.first(where: { $0.id == self.selected })?.id ?? self.filtered.first?.id)
        case .failure:
          self.failed = true
          self.message = "无法读取本机历史，请检查钥匙串或磁盘空间。"
        }
      }
    }
  }

  /// Explicit, on-demand and session-only. Read only the finished PNG, one
  /// bounded thumbnail at a time. OCR text is never stored alongside the image.
  func searchContents() {
    guard !rows.isEmpty, !loading else { return }
    if scanning { stopTextSearch(); return }
    if scanned == rows.count {
      textByImage.removeAll()
      scanned = 0
      if !filtered.contains(where: { $0.id == selected }) { select(filtered.first?.id) }
      return
    }
    scanning = true
    searchNext()
  }

  private func stopTextSearch() {
    searchGeneration &+= 1
    textReader.cancel()
    scanning = false
  }

  private func searchNext() {
    guard let id = rows.first(where: { textByImage[$0.id] == nil })?.id else {
      stopTextSearch()
      return
    }
    let ticket = searchGeneration
    ClipboardStore.queue.async { [weak self, store] in
      let png = try? store.image(id, preview: false)
      DispatchQueue.global(qos: .utility).async { [weak self] in
        let image = png.flatMap { CGImageSourceCreateWithData($0 as CFData, nil) }
          .flatMap { CaptureImage.decode($0, maxDimension: 2560) }
        DispatchQueue.main.async { [weak self] in
          guard let self, self.searchGeneration == ticket, self.scanning else { return }
          let finish: (RecognitionResult) -> Void = { [weak self] value in
            guard let self, self.searchGeneration == ticket, self.scanning else { return }
            if case .text(let text) = value { self.textByImage[id] = String(text.prefix(16_384)) }
            else {
              self.textByImage[id] = ""
              self.message = "部分图片无法识别，仍可按名称、日期或尺寸查找。"
            }
            self.scanned = self.textByImage.count
            if self.selected == nil, let first = self.filtered.first { self.select(first.id) }
            self.searchNext()
          }
          guard let image else { finish(.failed("")); return }
          self.textReader.start(image: image, state: .init(selection: image.extent), qr: false, completion: finish)
        }
      }
    }
  }

  func select(_ key: Data?) {
    selected = key
    preview = nil
    loadImage(preview: true) { [weak self] data in self?.preview = NSImage(data: data) }
  }

  func loadImage(preview: Bool = false, complete: @escaping (Data) -> Void) {
    imageRequest &+= 1
    guard let id = selected else { return }
    let ticket = generation, request = imageRequest
    ClipboardStore.queue.async { [weak self, store] in
      let data = try? store.image(id, preview: preview)
      DispatchQueue.main.async { [weak self] in
        guard let self, self.generation == ticket, self.imageRequest == request, self.selected == id else { return }
        if let data { complete(data) }
        else { self.message = "这张图片已不可用。" }
      }
    }
  }
}
