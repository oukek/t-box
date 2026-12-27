import AppKit
import SwiftUI
import UniformTypeIdentifiers

@available(macOS 12, *)
@MainActor
protocol CaptureEditorDelegate: AnyObject {
  var translation: TranslationRequest? { get }
  func export(_ data: Data, type: UTType, name: String, from editor: CaptureEditor?, done: (() -> Void)?)
  func saveCapture(_ data: Data, from editor: CaptureEditor, format: CaptureImageFormat, finalPNG: Data?)
  func chooseImages(for editor: CaptureEditor?, session: CompositionSession?)
  func editResult(_ image: CGImage, from editor: CaptureEditor)
  func activate(_ editor: CaptureEditor)
  func endEditing()
  func delay(_ seconds: Int)
  func pin(_ image: CGImage, at frame: CGRect)
  func scroll(_ editor: CaptureEditor)
  func record(_ editor: CaptureEditor)
  func publishCapture(_ data: Data, type: NSPasteboard.PasteboardType) -> CapturePasteboardWrite?
  func completed(_ data: Data, on display: CaptureDisplay, showPreview: Bool)
  func saveCapture(_ data: Data, from editor: CaptureEditor)
}

@available(macOS 12, *)
extension CaptureEditorDelegate {
  func writeCapture(_ data: Data, type: NSPasteboard.PasteboardType) -> Bool {
    publishCapture(data, type: type) != nil
  }
}

@available(macOS 12, *)
@MainActor
final class CaptureEditor {
  let panel: CapturePanel
  let canvas: CaptureCanvas
  let doc: CaptureDocument
  let settings: CaptureSettings
  let display: CaptureDisplay
  let live: Bool
  weak var delegate: CaptureEditorDelegate?
  var intent: CaptureShortcut
  var toolbar: NSView?
  private var toolbarRevision = 0
  var pointerSelection = CaptureSelectionInput()
  var accessory: NSView?
  var accessoryKind = ""
  // A document preview is not an applied privacy mask. Only the accessory may
  // finish an operation while a review, size or composition sheet is visible.
  var hasModalAccessory: Bool {
    switch accessoryKind {
    case "document", "composition", "size", "record": return true
    default: return false
    }
  }
  var toast: NSView?
  var annotation: AnnotationInput?
  var recognition: RecognitionModel?
  var review: DocumentReview?
  var composition: CompositionSession?
  let reader = ScreenRecognition()
  var space = false
  var regionTask: Task<SmartSelection?, Never>?
  var clickRegion: CGRect?
  var busy = false
  var closed = false
  var renderTicket = 0
  var customBar: CGPoint?
  var barrier: (() -> Void)?

  init(frozen: FrozenScreen, live: Bool, intent: CaptureShortcut, settings: CaptureSettings) {
    display = frozen.display
    self.live = live
    self.intent = intent == .timer ? .screenshot : intent
    self.settings = settings
    doc = CaptureDocument(frozen.image, screen: display.frame, fit: !live)
    doc.styles = settings.styles
    canvas = CaptureCanvas(document: doc, display: display, targets: frozen.windows)
    canvas.format = settings.format
    canvas.windowMode = intent == .window
    panel = CapturePanel(frame: display.frame)
    panel.title = "方舟截图"
    panel.contentView = canvas
    canvas.editor = self
    panel.onKey = { [weak self] in self?.key($0) == true }
    panel.dismiss = { [weak self] in self?.delegate?.endEditing() }
  }

  func activate() { delegate?.activate(self) }

  func prepareRegions() {
    guard live, settings.smart, canvas.smart == nil, regionTask == nil else { return }
    let source = doc.image
    let task = Task.detached(priority: .userInitiated) { SmartSelection.analyze(source) }
    regionTask = task
    Task { [weak self] in
      let result = await task.value
      guard let self, !self.closed, !task.isCancelled else { return }
      self.canvas.smart = result
      self.regionTask = nil
    }
  }

  func focus(_ active: Bool) {
    canvas.active = active
    if active {
      prepareRegions()
      panel.makeKeyAndOrderFront(nil)
      panel.makeFirstResponder(canvas)
      canvas.point = doc.geometry.imagePoint(canvas.convert(panel.mouseLocationOutsideOfEventStream, from: nil))
      updateBar()
      if !live && intent == .text { intent = .screenshot; perform(.recognize(false)) }
    } else {
      removeBar()
      clearAccessory()
      panel.orderFrontRegardless()
    }
    canvas.needsDisplay = true
  }

  func close() {
    closed = true
    regionTask?.cancel()
    renderTicket &+= 1
    clearAccessory()
    panel.orderOut(nil)
    panel.contentView = nil
    panel.close()
    barrier?()
    barrier = nil
  }

  func removeBar() {
    toolbarRevision &+= 1
    toolbar?.removeFromSuperview()
    canvas.avoiding = nil
    toolbar = nil
  }

  func updateBar() {
    removeBar()
    guard !closed, !busy, canvas.active, canvas.gesture == nil, !canvas.picking, annotation == nil else { return }
    let safe = canvas.safe
    let g = doc.geometry
    let revision = toolbarRevision, press = panel.primaryPress
    let send: (CaptureAction) -> Void = { [weak self] action in
      guard let self, self.toolbarRevision == revision, self.toolbar?.isHidden == false,
            !self.panel.handlingPrimaryButton || self.panel.primaryPress != press else { return }
      self.perform(action)
    }
    let host: NSView
    if doc.selection.isEmpty {
      host = NSHostingView(rootView: CaptureStartBar(intent: intent, live: live, send: send))
    } else {
      host = CaptureToolbar.host(fitting: safe.width, doc: doc, live: live, send: send) { [weak self] in
        guard let self, !self.closed, !self.busy, self.accessory == nil,
          self.canvas.gesture == nil, self.toolbarRevision == revision else { return }
        self.reader.prime(image: self.doc.image, state: self.doc.state)
      }
    }
    let size = host.fittingSize
    let chosen = g.viewRect(doc.selection)
    let y: CGFloat
    if doc.selection.isEmpty { y = safe.maxY - size.height - 14 }
    else if chosen.maxY + 14 + size.height <= safe.maxY { y = chosen.maxY + 14 }
    else if chosen.minY - 42 - size.height >= safe.minY { y = chosen.minY - 42 - size.height }
    else { y = chosen.maxY - size.height - 14 }
    let x = (doc.selection.isEmpty ? safe.midX : chosen.midX) - size.width / 2
    let origin = customBar ?? CGPoint(x: x, y: y)
    let bar = MovableCaptureBar(host: host) { [weak self] position in
      self?.customBar = position
      self?.canvas.avoiding = self?.toolbar?.frame
    }
    bar.frame = CGRect(origin: origin, size: size).placed(in: safe)
    canvas.addSubview(bar)
    toolbar = bar
    toolbar?.isHidden = hasModalAccessory
    canvas.avoiding = hasModalAccessory ? nil : bar.frame
  }

  func clearAccessory(keepingRecognition: Bool = false) {
    if !keepingRecognition { reader.cancel() }
    recognition = nil
    review?.translation.cancel()
    review = nil
    composition?.cancel()
    composition = nil
    canvas.sensitivePreview = []
    accessory?.removeFromSuperview()
    accessory = nil
    accessoryKind = ""
    toolbar?.isHidden = false
    canvas.avoiding = toolbar?.frame
    if canvas.active && !closed && annotation == nil { panel.makeFirstResponder(canvas) }
    let resume = barrier
    barrier = nil
    resume?()
  }

  func show<V: View>(_ view: V, kind: String, beside: Bool = false, centered: Bool = false) {
    let host = NSHostingView(rootView: view.environment(\.colorScheme, .dark))
    let safe = canvas.safe, size = host.fittingSize, target = doc.geometry.viewRect(doc.selection)
    let bar = toolbar?.frame ?? safe
    var origin = CGPoint(x: bar.midX - size.width / 2, y: bar.minY - size.height - 10)
    if centered {
      origin = CGPoint(x: safe.midX - size.width / 2, y: safe.midY - size.height / 2)
    } else if beside {
      let right = target.maxX + 18, left = target.minX - size.width - 18
      let x = right + size.width <= safe.maxX ? right : left >= safe.minX ? left : safe.maxX - size.width
      origin = CGPoint(x: x, y: target.midY - size.height / 2)
      if CGRect(origin: origin, size: size).placed(in: safe).intersects(bar), bar.minY - size.height - 8 >= safe.minY {
        origin.y = bar.minY - size.height - 8
      }
    } else if origin.y < safe.minY {
      origin.y = bar.maxY + 10
    }
    let view: NSView
    if beside {
      view = MovableCaptureBar(host: host, titleDrag: true) { _ in }
    } else { view = host }
    view.frame = CGRect(origin: origin, size: size).placed(in: safe)
    accessory?.removeFromSuperview()
    canvas.addSubview(view)
    accessory = view
    accessoryKind = kind
    if hasModalAccessory {
      toolbar?.isHidden = true
      canvas.avoiding = nil
    }
  }

  func notice(_ value: String, duration: Double = 2.4) {
    toast?.removeFromSuperview()
    let view: NSView = NSHostingView(rootView: CaptureCard(padding: 12) { Text(value) })
    let size = view.fittingSize
    view.frame = CGRect(x: canvas.safe.midX - size.width / 2, y: canvas.safe.minY + 22, width: size.width, height: size.height)
    canvas.addSubview(view)
    toast = view
    if duration > 0 {
      DispatchQueue.main.asyncAfter(deadline: .now() + duration) { [weak self, weak view] in
        if self?.toast === view { view?.removeFromSuperview(); self?.toast = nil }
      }
    }
  }
}

@available(macOS 12, *)
private final class MovableCaptureBar: NSView {
  private var offset = CGPoint.zero
  private var original = CGPoint.zero
  private let moved: (CGPoint) -> Void
  private let titleDrag: Bool
  init(host: NSView, titleDrag: Bool = false, moved: @escaping (CGPoint) -> Void) {
    self.moved = moved
    self.titleDrag = titleDrag
    super.init(frame: CGRect(origin: .zero, size: host.fittingSize))
    host.frame = bounds
    addSubview(host)
  }
  required init?(coder: NSCoder) { fatalError() }
  override func hitTest(_ point: NSPoint) -> NSView? {
    guard frame.contains(point) else { return nil }
    if titleDrag && point.y < frame.minY + 45 && point.x < frame.maxX - 56 { return self }
    return frame.insetBy(dx: 5, dy: 6).contains(point) ? super.hitTest(point) : self
  }
  override func resetCursorRects() {
    super.resetCursorRects()
    if titleDrag { addCursorRect(CGRect(x: 0, y: bounds.height - 45, width: bounds.width - 56, height: 45), cursor: .openHand) }
  }
  override func mouseDown(with event: NSEvent) {
    original = frame.origin
    offset = event.locationInWindow
  }
  override func mouseDragged(with event: NSEvent) {
    guard let canvas = superview as? CaptureCanvas else { return }
    let d = event.locationInWindow.minus(offset)
    let next = CGRect(origin: original.adding(CGPoint(x: d.x, y: -d.y)), size: frame.size)
    frame = next.placed(in: canvas.safe)
    moved(frame.origin)
  }
}
