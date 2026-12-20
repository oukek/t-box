import AppKit
import UniformTypeIdentifiers

/// Compression is intentionally a separate, unimplemented extension point.
/// Format conversion has no "quality" or target-size policy.
protocol CaptureImageCompressor {
  func compress(_ image: CGImage, maximumBytes: Int, type: UTType) async throws -> Data
}

enum CaptureImageFormat: String, CaseIterable {
  case png = "PNG", jpeg = "JPEG", heic = "HEIC", tiff = "TIFF"
  var type: UTType {
    switch self {
    case .png: return .png
    case .jpeg: return .jpeg
    case .heic: return .heic
    case .tiff: return .tiff
    }
  }
  static var available: [Self] {
    let types = CGImageDestinationCopyTypeIdentifiers() as? [String] ?? []
    return allCases.filter { types.contains($0.type.identifier) }
  }
  func encode(_ image: CGImage) -> Data? {
    if self == .png { return CaptureImage.png(image) }
    let data = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(data, type.identifier as CFString, 1, nil) else { return nil }
    let prepared: CGImage
    if self == .jpeg || self == .heic {
      guard let ctx = CaptureImage.context(image.width, image.height) else { return nil }
      ctx.setFillColor(CGColor(gray: 1, alpha: 1))
      ctx.fill(image.extent)
      ctx.draw(image, in: image.extent)
      guard let flat = ctx.makeImage() else { return nil }
      prepared = flat
    } else { prepared = image }
    CGImageDestinationAddImage(destination, prepared, nil)
    return CGImageDestinationFinalize(destination) ? data as Data : nil
  }
}

@available(macOS 12, *)
extension CaptureController {
  func export(_ data: Data, type: UTType, name: String, from editor: CaptureEditor? = nil,
              done: (() -> Void)? = nil) {
    guard settings != nil, savePanel == nil, !data.isEmpty,
      editor == nil || editors.contains(where: { $0 === editor }) else { return }
    let ticket = generation
    for item in editors { item.panel.orderOut(nil) }
    let panel = NSSavePanel()
    savePanel = panel
    panel.title = "保存文件"
    panel.nameFieldStringValue = name
    panel.allowedContentTypes = [type]
    panel.canCreateDirectories = true
    panel.isExtensionHidden = false
    panel.level = .floating
    let restore: (Bool) -> Void = { [weak self, weak editor] failed in
      guard let self, self.generation == ticket else { return }
      self.savePanel = nil
      if let editor, !editor.closed {
        for item in self.editors { item.panel.orderFrontRegardless() }
        editor.panel.makeKeyAndOrderFront(nil)
        if failed { editor.notice("保存失败，选区已保留。请换个位置重试。") }
      } else if failed {
        self.showMessage(title: "未能保存文件", detail: "请检查可用空间和保存位置。", actions: [
          .init("取消") {}, .init("重新选择", CaptureTheme.mint) { [weak self] in self?.export(data, type: type, name: name) },
        ])
      }
    }
    panel.begin { [weak self] response in
      guard let self, self.generation == ticket else { return }
      guard response == .OK, let url = panel.url else { restore(false); return }
      Task {
        let success = await Task.detached(priority: .userInitiated) { (try? data.write(to: url, options: .atomic)) != nil }.value
        guard self.generation == ticket else { return }
        if !success { restore(true); return }
        self.savePanel = nil
        if done == nil && editor != nil { restore(false); editor?.notice("文件已保存") }
        else { done?() }
      }
    }
  }

  func saveCapture(_ data: Data, from editor: CaptureEditor, format: CaptureImageFormat, finalPNG: Data?) {
    let base = String(CaptureSave.filename(video: false).dropLast(4))
    export(data, type: format.type, name: base + "." + (format.type.preferredFilenameExtension ?? format.rawValue.lowercased()),
           from: editor) { [weak self, weak editor] in
      guard let self, let editor else { return }
      self.endEditing()
      if let finalPNG { self.completed(finalPNG, on: editor.display, showPreview: true) }
    }
  }
}
