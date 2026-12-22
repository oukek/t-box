import AppKit
import Photos

/// The system library is a separate authority. Never traverse a Photos bundle
/// or translate an asset identifier into an arbitrary local file path.
enum MacPhotos {
  struct Shot: Identifiable {
    let id: String
    let area: Int
    let size: String
    let date: Date?
    let modified: Date?
    let favorite: Bool
    init(_ asset: PHAsset) {
      id = asset.localIdentifier
      area = asset.pixelWidth * asset.pixelHeight
      size = "\(asset.pixelWidth) × \(asset.pixelHeight)"
      date = asset.creationDate
      modified = asset.modificationDate
      favorite = asset.isFavorite
    }
  }

  static func allowed() -> Bool {
    let value = PHPhotoLibrary.authorizationStatus(for: .readWrite)
    return value == .authorized || value == .limited
  }

  static func image(_ asset: PHAsset, edge: Int) -> CGImage? {
    let options = PHImageRequestOptions()
    options.isSynchronous = true
    options.isNetworkAccessAllowed = false
    options.deliveryMode = .highQualityFormat
    options.resizeMode = .fast
    var result: CGImage?
    PHImageManager.default().requestImage(for: asset, targetSize: CGSize(width: edge, height: edge),
      contentMode: .aspectFit, options: options) { item, _ in
        result = item?.cgImage(forProposedRect: nil, context: nil, hints: nil)
      }
    return result
  }

  static func thumbnail(_ id: String, edge: Int) -> CGImage? {
    guard allowed(), let photo = PHAsset.fetchAssets(withLocalIdentifiers: [id], options: nil).firstObject else { return nil }
    return image(photo, edge: edge)
  }

  static func scan(job: MacScanJob) throws -> [[Shot]] {
    guard allowed() else { throw MacReviewError.noAccess }
    let options = PHFetchOptions()
    options.includeHiddenAssets = false
    options.includeAssetSourceTypes = .typeUserLibrary
    let results = PHAsset.fetchAssets(with: .image, options: options)
    var shots = [Shot]()
    var matcher = MacSimilar()
    job.progress.stage = "本地比对中"
    job.progress.total = results.count
    for i in 0..<results.count {
      try job.tick(visit: true)
      if i % 64 == 0 && !allowed() { throw MacReviewError.noAccess }
      if i >= 100_000 { job.progress.limited = true; break }
      job.progress.completed = i + 1
      autoreleasepool {
        let asset = results.object(at: i)
        guard let picture = image(asset, edge: 160), let print = MacImagePrint.read(picture) else {
          job.progress.skip("本地没有可用缩略图")
          return
        }
        matcher.add(print, at: shots.count)
        shots.append(Shot(asset))
      }
    }
    return matcher.groups.filter { $0.count > 1 }.map { group in
      group.map { shots[$0] }.sorted { a, b in
        if a.favorite != b.favorite { return a.favorite }
        if a.area != b.area { return a.area > b.area }
        return a.id < b.id
      }
    }
  }

  static func verify(_ groups: [[Shot]], ids: Set<String>) throws -> [PHAsset] {
    guard !ids.isEmpty, allowed() else { throw MacReviewError.noAccess }
    let affected = groups.filter { $0.contains { ids.contains($0.id) } }
    let members = affected.flatMap { $0 }
    let live = PHAsset.fetchAssets(withLocalIdentifiers: members.map(\.id), options: nil)
    var table = [String: PHAsset]()
    for index in 0..<live.count {
      try Task.checkCancellation()
      let asset = live.object(at: index)
      table[asset.localIdentifier] = asset
    }
    for group in affected {
      try Task.checkCancellation()
      guard group.contains(where: { shot in
        guard !ids.contains(shot.id), let retained = table[shot.id] else { return false }
        return retained.modificationDate == shot.modified && retained.pixelWidth * retained.pixelHeight == shot.area
      }) else { throw MacReviewError.changed }
    }
    let shots = members.filter { ids.contains($0.id) }
    guard shots.count == ids.count else { throw MacReviewError.changed }
    return try shots.map { item in
      guard let asset = table[item.id], asset.modificationDate == item.modified, asset.canPerform(.delete),
        asset.isFavorite == item.favorite else { throw MacReviewError.changed }
      return asset
    }
  }
}

@MainActor
final class MacPhotoSession: ObservableObject {
  @Published private(set) var groups = [[MacPhotos.Shot]]()
  @Published private(set) var selected = Set<String>()
  @Published private(set) var progress: MacScanProgress?
  @Published private(set) var skipped = 0
  @Published private(set) var limited = false
  @Published private(set) var denied = false
  @Published private(set) var removing = false
  @Published var message = ""
  @Published var confirming = false
  @Published var preview: MacPhotos.Shot?
  private var ticket = UUID()
  private var task: Task<Void, Never>?

  deinit { task?.cancel() }

  func clear() {
    ticket = UUID()
    task?.cancel()
    task = nil
    groups = []
    selected = []
    removing = false
    confirming = false
    preview = nil
    progress = nil
    denied = false
    message = ""
    skipped = 0
    limited = false
  }

  func checkPermission() {
    if MacPhotos.allowed() {
      if denied { start() }
    } else if !denied && PHPhotoLibrary.authorizationStatus(for: .readWrite) != .notDetermined {
      clear()
      denied = true
    }
  }

  func start() {
    guard !removing else { return }
    clear()
    let id = ticket
    progress = MacScanProgress(stage: "正在检查照片权限")
    PHPhotoLibrary.requestAuthorization(for: .readWrite) { [weak self] status in
      DispatchQueue.main.async {
        guard let self, self.ticket == id else { return }
        guard status == .authorized || status == .limited else {
          self.progress = nil
          self.denied = true
          return
        }
        self.scan(id)
      }
    }
  }

  private func scan(_ id: UUID) {
    let job = MacScanJob()
    job.onProgress = { [weak self] value in
      DispatchQueue.main.async { if self?.ticket == id && self?.progress != nil { self?.progress = value } }
    }
    task = Task.detached(priority: .utility) { [weak self] in
      let groups = try? MacPhotos.scan(job: job)
      if !Task.isCancelled { await self?.finish(id, groups, job.progress) }
    }
  }

  private func finish(_ id: UUID, _ result: [[MacPhotos.Shot]]?, _ stats: MacScanProgress) {
    guard ticket == id else { return }
    task = nil
    groups = result ?? []
    skipped = stats.skipped
    limited = stats.limited
    progress = nil
    if result == nil { checkPermission(); message = "图库读取中断，请检查权限" }
  }

  func toggle(_ shot: MacPhotos.Shot, in group: [MacPhotos.Shot]) {
    if selected.remove(shot.id) != nil { return }
    if group.contains(where: { $0.id != shot.id && !selected.contains($0.id) }) { selected.insert(shot.id) }
    else { message = "每组至少保留一张照片" }
  }

  func suggest() {
    selected = selected.isEmpty ? Set(groups.flatMap { $0.dropFirst().filter { !$0.favorite }.map(\.id) }) : []
  }

  func removeConfirmed() {
    guard confirming, !selected.isEmpty, !removing else { return }
    confirming = false
    removing = true
    let id = ticket
    let ids = selected
    let snapshot = groups
    task = Task { [weak self] in
      let check = Task.detached(priority: .userInitiated) { try MacPhotos.verify(snapshot, ids: ids) }
      do {
        let assets = try await withTaskCancellationHandler(operation: { try await check.value }, onCancel: { check.cancel() })
        guard !Task.isCancelled, let self, self.ticket == id, MacPhotos.allowed() else {
          if self?.ticket == id { self?.checkPermission() }
          return
        }
        self.submit(assets, selected: ids, ticket: id)
      } catch {
        guard !Task.isCancelled, let self, self.ticket == id else { return }
        self.removing = false
        self.message = "照片、权限或保留项已变化，请重新比较"
      }
    }
  }

  private func submit(_ assets: [PHAsset], selected ids: Set<String>, ticket id: UUID) {
    PHPhotoLibrary.shared().performChanges({
      PHAssetChangeRequest.deleteAssets(assets as NSArray)
    }) { [weak self] done, _ in
      DispatchQueue.main.async {
        guard let self, self.ticket == id else { return }
        self.removing = false
        if done {
          self.groups = self.groups.map { $0.filter { !ids.contains($0.id) } }.filter { $0.count > 1 }
          self.selected = []
          self.message = "已在系统图库中删除 \(ids.count) 张照片"
        } else { self.message = "操作已取消或系统未能完成删除" }
      }
    }
  }
}

