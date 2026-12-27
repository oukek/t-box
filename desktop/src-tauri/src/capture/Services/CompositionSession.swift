import AppKit
import UniformTypeIdentifiers

enum CompositionMode: String, CaseIterable {
  case layout = "图片拼接", frame = "美化", format = "格式转换"
}
enum CompositionOutput { case edit, copy, save }

@available(macOS 12, *)
@MainActor
final class CompositionSession: ObservableObject {
  @Published var tab: CompositionMode
  @Published var design: ImageComposition { didSet { refresh() } }
  @Published private(set) var items: [CompositionItem] = []
  @Published var format = CaptureImageFormat.png
  @Published var busy = false
  @Published var error = ""
  @Published var label = ""
  @Published var preview: CGImage?
  private var revision = 0
  private var previewTask: Task<CGImage, Error>?
  private var outputTask: Task<CGImage, Error>?
  var close: () -> Void = {}
  var add: () -> Void = {}
  var finish: (CompositionOutput, CGImage, Data?, Data?) -> Void = { _, _, _, _ in }
  var ready: Bool { preview != nil && !busy && !items.isEmpty && !label.isEmpty }

  init(mode: CompositionMode) {
    tab = mode
    design = mode == .frame ? .framed : ImageComposition()
  }

  func append(_ values: [CompositionItem]) {
    guard !values.isEmpty else { return }
    items += values
    refresh()
  }

  func move(_ index: Int, by delta: Int) {
    guard !busy, items.indices.contains(index), items.indices.contains(index + delta) else { return }
    items.swapAt(index, index + delta)
    refresh()
  }

  func remove(_ index: Int) {
    guard !busy, items.count > 1, items.indices.contains(index) else { return }
    items.remove(at: index)
    refresh()
  }

  func cancel() {
    revision &+= 1
    previewTask?.cancel()
    outputTask?.cancel()
    previewTask = nil
    outputTask = nil
  }

  private func refresh() {
    cancel()
    let ticket = revision, values = items, options = design
    error = ""
    label = ""
    preview = nil
    guard !values.isEmpty else { return }
    do { label = try options.plan(values).label }
    catch { self.error = error.localizedDescription; return }
    let task = Task.detached(priority: .userInitiated) { try options.render(values, previewLimit: 1120) }
    previewTask = task
    Task { [weak self] in
      let result = await task.result
      guard let self, ticket == self.revision else { return }
      self.previewTask = nil
      switch result {
      case .success(let image): self.preview = image
      case .failure(let issue): self.error = issue.localizedDescription
      }
    }
  }

  func submit(_ action: CompositionOutput) {
    guard ready else { return }
    busy = true
    error = ""
    let ticket = revision, values = items, options = design, type = format
    let task = Task.detached(priority: .userInitiated) { try options.render(values) }
    outputTask = task
    Task { [weak self] in
      do {
        let image = try await task.value
        guard self?.revision == ticket else { return }
        let (png, file) = await Task.detached(priority: .userInitiated) { () -> (Data?, Data?) in
          guard action != .edit else { return (nil, nil) }
          let png = CaptureImage.png(image)
          guard action == .save, type != .png else { return (png, png) }
          return (png, type.encode(image))
        }.value
        guard let self, self.revision == ticket else { return }
        self.outputTask = nil
        self.busy = false
        guard action == .edit || (png != nil && file != nil) else {
          self.error = "当前格式无法保存这张图片，请换用 PNG 或减小尺寸。"
          return
        }
        self.finish(action, image, png, file)
      } catch {
        guard let self, self.revision == ticket else { return }
        self.outputTask = nil
        self.busy = false
        self.error = error.localizedDescription
      }
    }
  }
}

@available(macOS 12, *)
extension CaptureController {
  func chooseImages(for editor: CaptureEditor?, session: CompositionSession?) {
    guard settings != nil, savePanel == nil, screenTask == nil,
          let display = editor?.display ?? preferredScreen.flatMap(CaptureDisplay.init),
          editor == nil || (editor?.composition === session && editors.contains(where: { $0 === editor })) else { return }
    let ticket = generation, panel = NSOpenPanel()
    savePanel = panel
    panel.allowedContentTypes = [.png, .jpeg, .heic, .tiff, .gif, .bmp, .webP]
    panel.allowsMultipleSelection = true
    panel.canChooseDirectories = false
    panel.title = "选择要拼接的图片"
    panel.prompt = "添加图片"
    panel.level = .floating
    panel.message = "最多 16 张，动图使用首帧。添加后可以调整顺序。"
    for current in editors { current.panel.orderOut(nil) }
    panel.begin { [weak self, weak session, weak editor] response in
      guard let self, self.generation == ticket else { return }
      self.savePanel = nil
      if let editor, !editor.closed {
        for current in self.editors { current.panel.orderFrontRegardless() }
        editor.panel.makeKeyAndOrderFront(nil)
      }
      guard response == .OK else { return }
      self.loadComposition(panel.urls, display: display, editor: editor, session: session)
    }
  }

  func combine(_ urls: [URL]) {
    guard settings != nil, !raiseIfActive(), let display = preferredScreen.flatMap(CaptureDisplay.init) else { return }
    loadComposition(urls, display:display, editor:nil, session:nil)
  }

  private func loadComposition(_ urls: [URL], display: CaptureDisplay, editor: CaptureEditor?, session: CompositionSession?) {
    let ticket = generation
    let existing = session?.items ?? []
    session?.busy = true
    let work = Task.detached(priority: .userInitiated) { try CompositionItem.load(urls, addingTo: existing) }
    self.screenTask = Task { [weak self, weak session, weak editor] in
      let result = await withTaskCancellationHandler(operation: { await work.result }, onCancel: { work.cancel() })
      guard let self, self.generation == ticket, !Task.isCancelled else { return }
      self.screenTask = nil
      if !existing.isEmpty && (editor?.composition !== session || session == nil) { return }
      session?.busy = false
      switch result {
      case .success(let items):
        if let session { session.append(items) }
        else if let first = items.first {
          self.present([FrozenScreen(display: display, image: first.image, windows: [])], live: false, intent: .screenshot)
          self.editors.first?.compose(.layout, loaded: items)
        }
      case .failure(let error):
        if let session { session.error = error.localizedDescription }
        else {
          self.showMessage(title: "无法添加图片", detail: error.localizedDescription, actions: [
            .init("取消") {}, .init("重新选择", CaptureTheme.mint) { [weak self] in self?.begin(.combine) },
          ])
        }
      }
    }
  }

  func editResult(_ image: CGImage, from editor: CaptureEditor) {
    guard !editor.closed, editors.contains(where: { $0 === editor }) else { return }
    endEditing()
    present([FrozenScreen(display: editor.display, image: image, windows: [])], live: false, intent: .screenshot)
  }
}
