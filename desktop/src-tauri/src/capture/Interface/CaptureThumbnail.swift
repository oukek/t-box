import SwiftUI
import UniformTypeIdentifiers

enum CaptureOutputAction { case edit, pin, save, copy, close }

@available(macOS 12, *)
@MainActor
final class CaptureThumbnail: CapturePanel {
  private var timer: Timer?
  var use: ((CaptureOutputAction) -> Void)?
  let bytes: Data

  init(data: Data, area: CGRect) {
    bytes = data
    super.init(frame: .zero, level: .floating)
    allowsKey = false
    title = "截图预览"
    let view = CaptureThumbnailView(bytes: data, hover: { [weak self] inside in
      if inside { self?.timer?.invalidate() } else { self?.countDown() }
    }, run: { [weak self] action in self?.use?(action) })
    host(view, centeredOn: CGPoint(x: area.maxX - 139, y: area.minY + 114), in: area, draggable: false)
    countDown()
  }

  func countDown() {
    timer?.invalidate()
    let timer = Timer(timeInterval: 6, repeats: false) { [weak self] _ in
      MainActor.assumeIsolated { self?.use?(.close) }
    }
    self.timer = timer
    RunLoop.main.add(timer, forMode: .common)
  }

  func invalidate() {
    timer?.invalidate()
    use = nil
    contentView = nil
    close()
  }
}

@available(macOS 12, *)
private struct CaptureThumbnailView: View {
  let bytes: Data
  let hover: (Bool) -> Void
  let run: (CaptureOutputAction) -> Void

  var body: some View {
    CaptureCard(padding: 8) {
      VStack(spacing: 5) {
        if let preview = NSImage(data: bytes) {
          Image(nsImage: preview).resizable().scaledToFit()
            .frame(width: 218, height: 126).background(Color.black.opacity(0.26)).cornerRadius(10)
            .overlay(DraggableCapture(data: bytes, open: { run(.edit) }))
            .help("单击重新标注，拖到其他软件或文件夹")
        }
        HStack(spacing: 6) {
          CaptureIcon(title: "重新标注", symbol: "pencil.tip.crop.circle", size: 28) { run(.edit) }
          CaptureIcon(title: "保存到文件", symbol: "square.and.arrow.down", size: 28) { run(.save) }
          CaptureIcon(title: "贴图置顶", symbol: "pin", size: 28) { run(.pin) }
          CaptureIcon(title: "复制图片", symbol: "doc.on.doc", size: 28) { run(.copy) }
          Spacer()
          CaptureIcon(title: "关闭预览", symbol: "xmark", size: 28) { run(.close) }
        }.frame(width: 216)
      }
    }.onHover(perform: hover)
  }
}

/// PNG pasteboard data for editors, a file promise for Finder. A drag never
/// creates a plaintext temporary file just to display a floating thumbnail.
@available(macOS 12, *)
private struct DraggableCapture: NSViewRepresentable {
  let data: Data
  let open: () -> Void
  func makeNSView(context: Context) -> DragSource { DragSource(bytes: data, open: open) }
  func updateNSView(_ nsView: DragSource, context: Context) {}

  final class DragSource: NSView, NSDraggingSource, NSFilePromiseProviderDelegate {
    let bytes: Data
    let open: () -> Void
    var start: NSEvent?
    init(bytes: Data, open: @escaping () -> Void) {
      self.bytes = bytes
      self.open = open
      super.init(frame: .zero)
    }
    required init?(coder: NSCoder) { fatalError() }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) { start = event }
    override func mouseUp(with event: NSEvent) {
      if start != nil { start = nil; open() }
    }
    override func mouseDragged(with event: NSEvent) {
      guard let start, start.locationInWindow.distance(event.locationInWindow) >= 4 else { return }
      self.start = nil
      let promise = PNGPromise(fileType: UTType.png.identifier, delegate: self)
      promise.userInfo = bytes
      let item = NSDraggingItem(pasteboardWriter: promise)
      item.setDraggingFrame(bounds, contents: NSImage(data: bytes))
      beginDraggingSession(with: [item], event: start, source: self)
    }
    func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation { .copy }
    nonisolated func filePromiseProvider(_ filePromiseProvider: NSFilePromiseProvider, fileNameForType fileType: String) -> String {
      CaptureSave.filename(video: false)
    }
    nonisolated func filePromiseProvider(_ filePromiseProvider: NSFilePromiseProvider, writePromiseTo url: URL,
                                        completionHandler: @escaping (Error?) -> Void) {
      do { try bytes.write(to: url, options: .withoutOverwriting); completionHandler(nil) }
      catch { completionHandler(error) }
    }
  }
}

private final class PNGPromise: NSFilePromiseProvider {
  override func writableTypes(for pasteboard: NSPasteboard) -> [NSPasteboard.PasteboardType] {
    super.writableTypes(for: pasteboard) + [.png]
  }
  override func pasteboardPropertyList(forType type: NSPasteboard.PasteboardType) -> Any? {
    type == .png ? userInfo : super.pasteboardPropertyList(forType: type)
  }
}

@available(macOS 12, *)
extension CaptureController {
  func hideThumbnail() {
    thumbnail?.invalidate()
    thumbnail = nil
  }

  func completed(_ data: Data, on display: CaptureDisplay, showPreview: Bool) {
    guard let settings else { return }
    history?.record(data)
    hideThumbnail()
    guard showPreview, settings.thumbnail else { return }
    let panel = CaptureThumbnail(data: data, area: display.visibleFrame)
    thumbnail = panel
    panel.use = { [weak self, weak panel] action in
      guard let self, let panel, self.thumbnail === panel else { return }
      self.hideThumbnail()
      if action != .close { self.useImage(data, action: action) }
    }
    panel.orderFrontRegardless()
  }

  func useImage(_ data: Data, action: CaptureOutputAction) {
    guard settings != nil, !raiseIfActive() else { return }
    switch action {
    case .edit: edit(data, recognize: false)
    case .copy:
      if !writeCapture(data, type: .png) { showMessage(title: "无法复制", detail: "请稍后重试。") }
    case .save: export(data, type: .png, name: CaptureSave.filename(video: false))
    case .pin:
      let ticket = generation
      screenTask = Task { [weak self] in
        let image = await Task.detached(priority: .userInitiated) { CaptureImage.decode(data) }.value
        guard let self, !Task.isCancelled, self.generation == ticket else { return }
        self.screenTask = nil
        guard let image, let screen = self.preferredScreen else { return }
        let s = image.extent.size, p = screen.visibleFrame.center
        let scale = max(screen.backingScaleFactor, s.width / (screen.visibleFrame.width * 0.65),
                        s.height / (screen.visibleFrame.height * 0.65))
        self.pin(image, at: CGRect(x: p.x - s.width / scale / 2, y: p.y - s.height / scale / 2,
                                   width: s.width / scale, height: s.height / scale))
      }
    case .close: break
    }
  }
}
