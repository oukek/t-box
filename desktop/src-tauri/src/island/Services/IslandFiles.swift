import AppKit
import Combine

enum IslandDrop: Int, CaseIterable {
  case shelf, application, airDrop
  var name: String {
    switch self { case .shelf: return "暂存"; case .application: return "交给应用"; case .airDrop: return "隔空投送" }
  }
  var hint: String {
    switch self { case .shelf: return "保留原文件"; case .application: return "选择打开方式"; case .airDrop: return "选择接收人" }
  }
  var symbol: String {
    switch self { case .shelf: return "tray"; case .application: return "square.grid.2x2"; case .airDrop: return "airplayaudio" }
  }
}

@available(macOS 12, *)
@MainActor
final class IslandFiles: NSObject, ObservableObject, NSSharingServiceDelegate, @preconcurrency NSSharingServicePickerDelegate {
  private static let queue = DispatchQueue(label: "ark.island.files", qos: .userInitiated)
  @Published private(set) var items: [IslandTrayStore.File] = []
  @Published private(set) var busy = false
  @Published var selected = Set<UUID>()
  @Published var preview: UUID?
  private var generation = UUID()
  private var transferID: UUID?
  private var store: IslandTrayStore?
  private var expiry: Timer?
  private var sharing: NSSharingService?
  private var picker: NSSharingServicePicker?
  var call: LauncherInputs.Call?
  var message: ((String) -> Void)?
  var presentHost: (() -> Void)?
  var sharingChanged: ((Bool) -> Void)?
  var process: ((FinderRequest) -> Void)?
  weak var anchor: NSView?

  var urls: [URL] { items.filter { selected.contains($0.id) }.compactMap(\.url) }
  /// The existing Finder worker saves beside the source. Never put output
  /// beside an expiring copy in the island's private directory.
  var tools: [FinderRequest.Action] {
    let files = urls
    guard !busy, process != nil, !files.isEmpty, files.count == selected.count,
      !items.contains(where: { $0.record.temporary && selected.contains($0.id) }) else { return [] }
    return [.archive, .extract, .image].filter { FinderRequest($0, files).valid() }
  }
  func run(_ action: FinderRequest.Action) {
    guard tools.contains(action), let process else { return }
    process(FinderRequest(action, urls))
  }

  func select(_ owner: String?) {
    reset()
    if let owner {
      store = .init(owner: owner)
      refresh()
    }
  }
  func reset() {
    generation = UUID()
    cancelTransfer()
    busy = false
    expiry?.invalidate()
    expiry = nil
    cancelSharing()
    store = nil; items = []
    clearSelection()
  }
  func cancelSharing() {
    guard sharing != nil || picker != nil else { return }
    sharing?.delegate = nil
    picker?.delegate = nil
    sharing = nil; picker = nil
    busy = false
    sharingChanged?(false)
  }
  func cancelTransfer() {
    guard transferID != nil else { return }
    transferID = nil
    busy = false
  }
  func clearSelection() { selected.removeAll(); preview = nil }
  func toggle(_ id: UUID) {
    if !selected.insert(id).inserted { selected.remove(id) }
  }
  func refresh() { modify { try $0.load() } }
  func remove(_ ids: Set<UUID>) {
    modify { try $0.remove(ids) }
  }
  private func modify(selectAdded: Bool = false, _ operation: @escaping (IslandTrayStore) throws -> [IslandTrayStore.File]) {
    guard let store else { return }
    let token = generation
    Self.queue.async { [weak self] in
      let result = Result { try operation(store) }
      DispatchQueue.main.async { [weak self] in
        guard let self, self.generation == token else { return }
        do {
          let files = try result.get()
          let added = Set(files.map(\.id)).subtracting(self.items.map(\.id))
          self.items = files
          if selectAdded && !added.isEmpty { self.selected = added }
          self.selected = self.selected.intersection(files.map(\.id))
          if !files.contains(where: { $0.id == self.preview }) { self.preview = nil }
          self.expiry?.invalidate()
          if let next = files.filter({ $0.record.temporary }).map(\.record.received).min() {
            let timer = Timer(fire: next.addingTimeInterval(IslandTrayStore.lifetime), interval: 0, repeats: false) { [weak self] _ in
              MainActor.assumeIsolated { self?.refresh() }
            }
            RunLoop.main.add(timer, forMode: .common)
            self.expiry = timer
          }
        } catch {
          self.message?((error as? IslandTrayStore.Failure)?.errorDescription ?? "暂存文件不可用，请检查文件和访问权限")
        }
      }
    }
  }

  func readImage(_ finish: @escaping (Data) -> Void) {
    guard !busy, urls.count == 1, let url = urls.first else { return }
    let token = generation
    let selection = selected
    Self.queue.async { [weak self] in
      let data = try? FileHandle(forReadingFrom: url).read(upToCount: 32 * 1024 * 1024 + 1)
      DispatchQueue.main.async { [weak self] in
        guard let self, self.generation == token, self.selected == selection else { return }
        guard let data, data.count <= 32 * 1024 * 1024 else { self.message?("图片不可读或超过 32 MB"); return }
        finish(data)
      }
    }
  }
  func paste() {
    let board = NSPasteboard.general
    if let urls = board.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL], !urls.isEmpty {
      receive(urls, at: .shelf)
      return
    }
    let png = board.data(forType: .png) ?? board.data(forType: .tiff).flatMap {
      NSBitmapImageRep(data: $0)?.representation(using: .png, properties: [:])
    }
    guard let data = png, data.count <= IslandTrayStore.limit else { message?("剪贴板中没有可暂存的文件或图片"); return }
    modify(selectAdded: true) { store in
      let parent = store.temporary.appendingPathComponent(UUID().uuidString)
      try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
      defer { try? FileManager.default.removeItem(at: parent) }
      let url = parent.appendingPathComponent("剪贴板图片.png")
      try data.write(to: url, options: .atomic)
      return try store.insert([url])
    }
  }

  func receive(_ urls: [URL], at target: IslandDrop) {
    guard !urls.isEmpty, store != nil else { message?("请选择可访问的文件"); return }
    switch target {
    case .shelf: modify(selectAdded: true) { try $0.insert(urls) }
    case .airDrop: airDrop(urls)
    case .application: transfer(urls)
    }
  }

  private func transfer(_ urls: [URL]) {
    guard !busy, let call else { return }
    busy = true
    let token = UUID()
    transferID = token
    Self.queue.async { [weak self] in
      let result = Result { try IslandTrayStore.payload(urls) }
      DispatchQueue.main.async { [weak self] in
        guard let self, self.transferID == token else { return }
        do {
          let body = try result.get()
          call("islandFiles", "", body) { [weak self] value in
            guard let self, self.transferID == token else { return }
            self.cancelTransfer()
            if value as? Bool == true { self.presentHost?() }
            else { self.message?("请先处理方舟中待接收的文件，或检查接收权限") }
          }
        } catch {
          self.cancelTransfer()
          self.message?((error as? IslandTrayStore.Failure)?.errorDescription ?? "无法读取文件，请检查权限")
        }
      }
    }
  }

  func airDrop(_ urls: [URL]) {
    guard !urls.isEmpty, !busy, let service = NSSharingService(named: .sendViaAirDrop), service.canPerform(withItems: urls) else {
      message?("隔空投送不可用，请检查设备和共享设置")
      return
    }
    sharing = service
    service.delegate = self
    busy = true
    sharingChanged?(true)
    service.perform(withItems: urls)
  }

  func share() {
    guard let anchor, !urls.isEmpty, !busy else { return }
    let sheet = NSSharingServicePicker(items: urls)
    picker = sheet
    sheet.delegate = self
    sharingChanged?(true)
    sheet.show(relativeTo: anchor.bounds, of: anchor, preferredEdge: .minY)
  }
  func sharingServicePicker(_ sharingServicePicker: NSSharingServicePicker, didChoose service: NSSharingService?) {
    guard sharingServicePicker === picker else { return }
    picker = nil
    sharing = service
    busy = service != nil
    if service == nil { sharingChanged?(false) }
  }
  func sharingServicePicker(_ sharingServicePicker: NSSharingServicePicker, delegateFor sharingService: NSSharingService) -> NSSharingServiceDelegate? {
    self
  }
  func sharingService(_ sharingService: NSSharingService, didShareItems items: [Any]) {
    finish(sharingService, "系统已完成共享")
  }
  func sharingService(_ sharingService: NSSharingService, didFailToShareItems items: [Any], error: Error) {
    finish(sharingService, (error as NSError).code == NSUserCancelledError ? "已取消共享" : "共享未完成，请检查接收设备")
  }
  private func finish(_ service: NSSharingService, _ status: String) {
    guard sharing === service else { return }
    sharing?.delegate = nil
    sharing = nil
    busy = false
    sharingChanged?(false)
    message?(status)
  }
}
