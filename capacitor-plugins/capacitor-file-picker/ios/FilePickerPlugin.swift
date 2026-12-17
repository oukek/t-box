import AVFoundation
import Capacitor
import PhotosUI
import UniformTypeIdentifiers
import UserNotifications

private struct PickerFailure: LocalizedError {
  let message: String
  var errorDescription: String? { message }
  init(_ message: String) { self.message = message }
}

private struct Selected {
  let url: URL
  let size: Int
}

@objc(FilePickerPlugin)
public final class FilePickerPlugin: CAPPlugin, CAPBridgedPlugin, UIImagePickerControllerDelegate, UINavigationControllerDelegate, UIDocumentPickerDelegate, PHPickerViewControllerDelegate, UIAdaptivePresentationControllerDelegate {
  public let identifier = "FilePickerPlugin"
  public let jsName = "TBoxFilePicker"
  public let pluginMethods: [CAPPluginMethod] = ["sources", "cameraPermission", "requestCameraPermission", "pick", "read", "release", "exportFile", "cancelExport", "takeShare"].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

  private let root = FileManager.default.temporaryDirectory.appendingPathComponent("tbox-selected-files", isDirectory: true)
  private var session: UUID?
  private var exportCall: CAPPluginCall?
  private var exportSession: UUID?
  private var cancelledExports = [UUID]()
  private var exportDirectory: URL?
  private weak var exportController: UIViewController?
  private var pending: CAPPluginCall?
  private var selected = [UUID: Selected]()
  private var types = [UTType]()
  private var limit = 1
  private var maxBytes = 0
  private weak var picker: UIViewController?
  private var loading: Progress?
  private var activeSceneObserver: NSObjectProtocol?

  public override func load() {
    // Previous process may have terminated while reading a cloud-backed file.
    try? FileManager.default.removeItem(at: root)
    activeSceneObserver = NotificationCenter.default.addObserver(forName: UIScene.didActivateNotification, object: nil, queue: .main) { [weak self] _ in
      self?.notifyListeners("shareCheck", data: [:])
    }
  }

  deinit {
    if let activeSceneObserver { NotificationCenter.default.removeObserver(activeSceneObserver) }
  }

  @objc public func takeShare(_ call: CAPPluginCall) {
    guard let root = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group.cn.tboxos.ark") else { call.resolve(); return }
    let directory = root.appendingPathComponent("Incoming")
    do {
      if let key = call.getString("acknowledge") {
        guard let id = UUID(uuidString:key) else { call.reject("分享标识无效"); return }
        let url = directory.appendingPathComponent(id.uuidString)
        if FileManager.default.fileExists(atPath:url.path) { try FileManager.default.removeItem(at:url) }
        let reminder = "incoming-share-" + id.uuidString.lowercased()
        let center = UNUserNotificationCenter.current()
        center.removePendingNotificationRequests(withIdentifiers: [reminder])
        center.removeDeliveredNotifications(withIdentifiers: [reminder])
        call.resolve(); return
      }
      for url in (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.contentModificationDateKey, .fileSizeKey])) ?? [] {
        let meta = try url.resourceValues(forKeys: [.contentModificationDateKey,.fileSizeKey])
        guard UUID(uuidString: url.lastPathComponent) != nil else { continue }
        guard let received = meta.contentModificationDate, received.timeIntervalSinceNow <= 0 else { continue }
        if received.timeIntervalSinceNow <= -600 || (meta.fileSize ?? 0) > 24000000 { try? FileManager.default.removeItem(at:url); continue }
        let json = try Data(contentsOf:url)
        guard var value = try JSONSerialization.jsonObject(with:json) as? [String:Any] else { continue }
        value["id"] = url.lastPathComponent.lowercased()
        value["expiresAt"] = Int(received.timeIntervalSince1970 * 1000) + 600000
        call.resolve(["share":value]); return
      }
      call.resolve()
    } catch { call.reject("读取分享失败") }
  }
  @objc public func exportFile(_ call: CAPPluginCall) {
    guard let name = call.getString("name"), !name.isEmpty, name != ".", name != "..", name == (name as NSString).lastPathComponent,
      let raw = call.getString("base64"), raw.count <= 44739244, let data = Data(base64Encoded: raw),
      let action = call.getString("action"), ["save","share"].contains(action) else { call.reject("导出文件无效"); return }
    let id = call.getString("session").flatMap(UUID.init(uuidString:)) ?? UUID()
    DispatchQueue.main.async {
      if let index = self.cancelledExports.firstIndex(of: id) {
        self.cancelledExports.remove(at: index)
        call.resolve(["done": false])
        return
      }
      guard self.exportCall == nil, self.session == nil, let host = self.bridge?.viewController, host.presentedViewController == nil else { call.reject("已有系统窗口打开"); return }
      let directory = self.root.appendingPathComponent(UUID().uuidString)
      do {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let file = directory.appendingPathComponent(name)
        try data.write(to: file)
        let controller: UIViewController
        if action == "save" {
          let picker = UIDocumentPickerViewController(forExporting: [file], asCopy: true)
          picker.delegate = self
          controller = picker
        } else {
          let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
          sheet.popoverPresentationController?.sourceView = host.view
          sheet.popoverPresentationController?.sourceRect = CGRect(x: host.view.bounds.midX, y: host.view.bounds.midY, width: 1, height: 1)
          sheet.completionWithItemsHandler = { _, done, _, error in self.finishExport(id, done, error) }
          controller = sheet
        }
        self.exportSession = id; self.exportDirectory = directory; self.exportCall = call; self.exportController = controller
        host.present(controller, animated: true)
        controller.presentationController?.delegate = self
      } catch { try? FileManager.default.removeItem(at: directory); call.reject(error.localizedDescription) }
    }
  }
  @objc public func cancelExport(_ call: CAPPluginCall) {
    DispatchQueue.main.async {
      guard let id = UUID(uuidString: call.getString("session") ?? "") else { call.reject("导出标识无效"); return }
      if id == self.exportSession {
        let controller = self.exportController
        self.finishExport(id, false)
        controller?.dismiss(animated: true)
      } else if !self.cancelledExports.contains(id) {
        self.cancelledExports.append(id)
        if self.cancelledExports.count > 32 { self.cancelledExports.removeFirst() }
      }
      call.resolve()
    }
  }

  private func finishExport(_ id: UUID, _ done: Bool, _ error: Error? = nil) {
    guard exportSession == id else { return }
    let call = exportCall
    if let directory = exportDirectory { try? FileManager.default.removeItem(at: directory) }
    exportSession = nil; exportCall = nil; exportDirectory = nil; exportController = nil
    if let error { call?.reject(error.localizedDescription) } else { call?.resolve(["done": done]) }
  }
  @objc public func sources(_ call: CAPPluginCall) {
    DispatchQueue.main.async {
      let sources = UIImagePickerController.isSourceTypeAvailable(.camera)
        ? ["camera", "photos", "files"] : ["photos", "files"]
      call.resolve(["sources": sources])
    }
  }

  @objc public func requestCameraPermission(_ call: CAPPluginCall) {
    AVCaptureDevice.requestAccess(for: .video) { _ in self.cameraPermission(call) }
  }

  @objc public func cameraPermission(_ call: CAPPluginCall) {
    let status: String
    switch AVCaptureDevice.authorizationStatus(for: .video) {
    case .notDetermined: status = "prompt"
    case .authorized: status = "granted"
    case .denied: status = "denied"
    case .restricted: status = "restricted"
    @unknown default: status = "restricted"
    }
    call.resolve(["status": status])
  }

  @objc public func pick(_ call: CAPPluginCall) {
    DispatchQueue.main.async {
      guard self.session == nil else { call.reject("已有文件选择器打开"); return }
      guard let id = UUID(uuidString: call.getString("session") ?? ""),
            let host = self.bridge?.viewController, host.presentedViewController == nil else {
        call.reject("当前无法打开文件选择器"); return
      }
      let tokens = (call.getString("accept") ?? "").lowercased().split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }
      self.types = tokens.compactMap { token in
        if token == "image/*" { return .image }
        if token == "video/*" { return .movie }
        if token == "audio/*" { return .audio }
        if token.hasPrefix(".") { return UTType(filenameExtension: String(token.dropFirst())) }
        return UTType(mimeType: token)
      }
      guard tokens.isEmpty || !self.types.isEmpty else { call.reject("无法识别允许的文件类型"); return }
      self.session = id
      self.pending = call
      self.maxBytes = min(32 * 1024 * 1024, max(1, call.getInt("maxBytes") ?? 1))
      self.limit = call.getBool("multiple") == true ? min(20, max(1, call.getInt("limit") ?? 10)) : 1
      let sources: [String]
      if let explicit = call.getArray("sources", String.self) {
        sources = explicit
      } else if let source = call.getString("source") {
        sources = [source]
      } else if !self.types.isEmpty && self.types.allSatisfy({ $0.conforms(to: .image) }) {
        sources = ["photos"]
      } else if !self.types.isEmpty && !self.types.contains(where: { $0.conforms(to: .image) }) {
        sources = ["files"]
      } else {
        sources = ["photos", "files"]
      }
      let available = sources.filter { source in
        switch source {
        case "camera": return UIImagePickerController.isSourceTypeAvailable(.camera) && self.cameraType != nil
        case "photos": return self.types.isEmpty || self.types.contains(where: { $0.conforms(to: .image) })
        case "files": return true
        default: return false
        }
      }
      guard let first = available.first else {
        self.session = nil
        self.pending = nil
        call.reject("当前设备或文件类型没有可用的选择来源", "DEVICE_UNSUPPORTED")
        return
      }
      func open(_ source: String) {
        guard self.session == id, self.pending != nil else { return }
        switch source {
        case "photos": self.presentPhotos(host)
        case "camera": self.openCamera(host, session: id)
        default: self.presentFiles(host)
        }
      }
      if available.count == 1 {
        open(first)
      } else {
        let menu = UIAlertController(title: "选择附件", message: nil, preferredStyle: .actionSheet)
        let titles = ["photos": "从照片图库选择", "camera": "拍照", "files": "浏览文件"]
        for source in available {
          menu.addAction(UIAlertAction(title: titles[source], style: .default) { _ in open(source) })
        }
        menu.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in self.cancel() })
        menu.popoverPresentationController?.sourceView = host.view
        menu.popoverPresentationController?.sourceRect = CGRect(x: host.view.bounds.midX, y: host.view.bounds.midY, width: 1, height: 1)
        self.present(menu, from: host)
      }
    }
  }

  private func present(_ controller: UIViewController, from host: UIViewController) {
    guard session != nil else { return }
    picker = controller
    host.present(controller, animated: true)
    controller.presentationController?.delegate = self
  }
  private func presentPhotos(_ host: UIViewController) {
    var config = PHPickerConfiguration()
    config.filter = .images
    config.selectionLimit = limit
    config.selection = .ordered
    config.preferredAssetRepresentationMode = .compatible
    let controller = PHPickerViewController(configuration: config)
    controller.delegate = self
    present(controller, from: host)
  }
  private var cameraType: UTType? {
    [UTType.jpeg, .png].first { format in types.isEmpty || types.contains(where: { format.conforms(to: $0) }) }
  }

  private func openCamera(_ host: UIViewController, session id: UUID) {
    func show(_ granted: Bool) {
      guard session == id, let call = pending else { return }
      guard granted else {
        pending = nil
        call.reject("无法使用相机，请检查系统设置中的相机权限", "DEVICE_PERMISSION_DENIED")
        return
      }
      let controller = UIImagePickerController()
      controller.sourceType = .camera
      controller.mediaTypes = [UTType.image.identifier]
      controller.delegate = self
      present(controller, from: host)
    }
    switch AVCaptureDevice.authorizationStatus(for: .video) {
    case .authorized: show(true)
    case .notDetermined:
      AVCaptureDevice.requestAccess(for: .video) { granted in DispatchQueue.main.async { show(granted) } }
    default: show(false)
    }
  }

  public func imagePickerControllerDidCancel(_ controller: UIImagePickerController) {
    guard controller === picker else { return }
    controller.dismiss(animated: true)
    picker = nil
    cancel()
  }

  public func imagePickerController(_ controller: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
    guard controller === picker, let id = session, let call = pending else { return }
    controller.dismiss(animated: true)
    picker = nil
    defer { pending = nil }
    do {
      guard let image = info[.originalImage] as? UIImage, let type = cameraType,
            let data = type == .png ? image.pngData() : image.jpegData(compressionQuality: 0.9)
      else { throw PickerFailure("无法读取拍摄的照片") }
      guard data.count <= maxBytes else { throw PickerFailure("拍摄的照片超过文件大小限制") }
      let directory = root.appendingPathComponent(id.uuidString)
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
      let name = "拍照-" + UUID().uuidString + (type == .png ? ".png" : ".jpg")
      let url = directory.appendingPathComponent(name)
      defer { try? FileManager.default.removeItem(at: url) }
      try data.write(to: url)
      call.resolve(["files": [try accept(url, type: type, name: name, id: id)]])
    } catch { call.reject(error.localizedDescription) }
  }

  private func presentFiles(_ host: UIViewController) {
    let controller = UIDocumentPickerViewController(forOpeningContentTypes: types.isEmpty ? [.data] : types, asCopy: true)
    controller.allowsMultipleSelection = limit > 1
    controller.delegate = self
    present(controller, from: host)
  }
  private func cancel() {
    pending?.resolve(["files": []])
    pending = nil
  }
  public func presentationControllerDidDismiss(_ controller: UIPresentationController) {
    if let id = exportSession, controller.presentedViewController === exportController { finishExport(id, false); return }
    if controller.presentedViewController === picker { cancel() }
  }
  public func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
    if let id = exportSession, controller === exportController { finishExport(id, false); return }
    if controller === picker { cancel() }
  }

  private func accept(_ url: URL, type: UTType, name: String, id: UUID) throws -> [String: Any] {
    guard session == id, pending != nil else { throw PickerFailure("已取消文件选择") }
    let values = try url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
    guard values.isRegularFile == true, let size = values.fileSize, size <= maxBytes else { throw PickerFailure("所选文件过大或不是普通文件") }
    guard selected.values.reduce(size, { $0 + $1.size }) <= 100 * 1024 * 1024 else { throw PickerFailure("单次选择的文件总量不能超过 100 MB") }
    guard types.isEmpty || types.contains(where: { type.conforms(to: $0) }) else { throw PickerFailure("所选文件类型不符合要求") }
    let key = UUID()
    let dir = root.appendingPathComponent(id.uuidString)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let copy = dir.appendingPathComponent(key.uuidString)
    try FileManager.default.copyItem(at: url, to: copy)
    selected[key] = Selected(url: copy, size: size)
    return ["id": key.uuidString, "name": name, "size": size, "type": type.preferredMIMEType ?? "application/octet-stream"]
  }

  public func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
    if let id = exportSession, controller === exportController { finishExport(id, !urls.isEmpty); return }
    guard controller === picker, let id = session, let call = pending else { return }
    defer { pending = nil }
    do {
      guard urls.count <= limit else { throw PickerFailure("选择的文件数量超过上限") }
      let files = try urls.map { url in
        let type = UTType(filenameExtension: url.pathExtension) ?? .data
        return try accept(url, type: type, name: url.lastPathComponent, id: id)
      }
      call.resolve(["files": files])
    } catch { call.reject(error.localizedDescription) }
  }

  public func picker(_ controller: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
    guard controller === picker else { return }
    controller.dismiss(animated: true)
    picker = nil
    guard let id = session, let call = pending else { return }
    Task { @MainActor in
      do {
        var files = [[String: Any]]()
        for result in results {
          guard session == id else { return }
          let provider = result.itemProvider
          let candidates = provider.registeredTypeIdentifiers.compactMap { UTType($0) } + [.jpeg, .png]
          guard let type = candidates.first(where: { candidate in
            candidate.conforms(to: .image) && (types.isEmpty || types.contains(where: { candidate.conforms(to: $0) })) && provider.hasItemConformingToTypeIdentifier(candidate.identifier)
          }) else { throw PickerFailure("照片格式不支持，请选择其他图片") }
          let stem = ((provider.suggestedName ?? "照片") as NSString).deletingPathExtension
          let file: [String: Any] = try await withCheckedThrowingContinuation { continuation in
            loading = provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, error in
              // The provider's URL is valid only for the duration of this callback.
              let copy = {
                do {
                  guard let url else { throw error ?? PickerFailure("照片尚未下载或无法读取") }
                  let fileType = UTType(filenameExtension: url.pathExtension).flatMap { $0.conforms(to: type) ? $0 : nil } ?? type
                  let ext = fileType.preferredFilenameExtension ?? url.pathExtension
                  continuation.resume(returning: try self.accept(url, type: fileType, name: stem + "." + ext, id: id))
                } catch { continuation.resume(throwing: error) }
              }
              if Thread.isMainThread { copy() } else { DispatchQueue.main.sync(execute: copy) }
            }
          }
          files.append(file)
        }
        if session == id { call.resolve(["files": files]) }
      } catch { if session == id { call.reject(error.localizedDescription) } }
      if session == id { pending = nil; loading = nil }
    }
  }

  @objc public func read(_ call: CAPPluginCall) {
    DispatchQueue.main.async {
      guard let id = self.session, id == UUID(uuidString: call.getString("session") ?? ""),
            let key = UUID(uuidString: call.getString("id") ?? ""), let item = self.selected[key],
            let offset = call.getInt("offset"), offset >= 0, offset < item.size else { call.reject("文件选择已失效"); return }
      DispatchQueue.global(qos: .userInitiated).async {
        do {
          let handle = try FileHandle(forReadingFrom: item.url)
          defer { try? handle.close() }
          try handle.seek(toOffset: UInt64(offset))
          guard let data = try handle.read(upToCount: 512 * 1024), !data.isEmpty else { throw PickerFailure("文件读取失败") }
          call.resolve(["base64": data.base64EncodedString()])
        } catch { call.reject(error.localizedDescription) }
      }
    }
  }
  @objc public func release(_ call: CAPPluginCall) {
    DispatchQueue.main.async {
      if let id = self.session, id == UUID(uuidString: call.getString("session") ?? "") {
        self.loading?.cancel()
        self.loading = nil
        self.picker?.dismiss(animated: true)
        self.picker = nil
        self.cancel()
        self.selected.removeAll()
        try? FileManager.default.removeItem(at: self.root.appendingPathComponent(id.uuidString))
        self.session = nil
      }
      call.resolve()
    }
  }
}
