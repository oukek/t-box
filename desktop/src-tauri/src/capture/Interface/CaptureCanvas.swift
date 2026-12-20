import AppKit

@available(macOS 12, *)
@MainActor
final class CaptureCanvas: NSView {
  let doc: CaptureDocument
  let safe: CGRect
  let targets: [WindowTarget]
  weak var editor: CaptureEditor?
  var point = CGPoint.zero {
    didSet {
      if oldValue != point && gesture == nil { updateRegions() }
    }
  }
  var smart: SmartSelection? { didSet { updateRegions(); needsDisplay = true } }
  var regions: [CGRect] = []
  var regionIndex = 0
  var candidate: CGRect? {
    guard active, !windowMode, !picking, gesture == nil, doc.selection.isEmpty,
      doc.ratio == nil, editor?.settings.smart == true, editor?.intent != .color,
      regions.indices.contains(regionIndex) else { return nil }
    return regions[regionIndex]
  }

  func updateRegions() {
    let previous = regionIndex > 0 && regions.indices.contains(regionIndex) ? regions[regionIndex] : nil
    regionIndex = 0
    regions = []
    guard doc.selection.isEmpty, editor?.settings.smart == true else { return }
    let window = targets.first { $0.rect.contains(point) }
    // Window bounds are already available while the frozen pixels are being analyzed.
    regions = smart?.regions(at: point, in: window?.rect ?? doc.geometry.extent) ?? []
    if let window { regions.append(window.rect) }
    if let previous, let index = regions.firstIndex(of: previous) { regionIndex = index }
  }
  var active = false
  var gesture: EditingGesture?
  var picking = false
  var recordPreview = false
  var sensitivePreview = [CGRect]() { didSet { needsDisplay = true } }
  var windowMode = false
  var format: CaptureColor.Format = .hex
  var editing: UUID?
  var avoiding: CGRect?
  private var track: NSTrackingArea?
  private var preview: CGImage?
  private var previewVersion = -1
  private var previewCrop = CGRect.zero
  override var isFlipped: Bool { true }
  override var acceptsFirstResponder: Bool { true }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  var target: WindowTarget? { windowMode && doc.selection.isEmpty ? targets.first { $0.rect.contains(point) } : nil }
  var showLoupe: Bool { active && (picking || (!windowMode && doc.selection.isEmpty) || gesture?.adjustingSelection == true) }

  init(document: CaptureDocument, display: CaptureDisplay, targets: [WindowTarget]) {
    doc = document
    self.targets = targets
    let visible = display.visibleFrame
    safe = CGRect(x: visible.minX - display.frame.minX, y: display.frame.maxY - visible.maxY,
                  width: visible.width, height: visible.height).insetBy(dx: 10, dy: 10)
    super.init(frame: CGRect(origin: .zero, size: display.frame.size))
    wantsLayer = true
    layerContentsRedrawPolicy = .onSetNeedsDisplay
  }

  required init?(coder: NSCoder) { fatalError() }
  override func updateTrackingAreas() {
    if let track { removeTrackingArea(track) }
    let next = NSTrackingArea(rect: .zero, options: [.mouseMoved, .mouseEnteredAndExited, .activeAlways, .inVisibleRect],
                              owner: self, userInfo: nil)
    track = next
    addTrackingArea(next)
    super.updateTrackingAreas()
  }

  override func draw(_ dirtyRect: NSRect) {
    guard let ctx = NSGraphicsContext.current?.cgContext else { return }
    let g = doc.geometry
    ctx.setFillColor(CGColor(gray: 0.08, alpha: 0.97))
    ctx.fill(bounds)
    ctx.drawTopLeft(doc.image, in: g.viewport)
    let hover = active ? target : nil
    let selection = hover?.rect ?? candidate ?? doc.selection
    let focus = g.viewRect(selection)
    ctx.saveGState()
    ctx.addRect(bounds)
    if !selection.isEmpty { ctx.addRect(focus) }
    ctx.clip(using: .evenOdd)
    ctx.setFillColor(CGColor(red: 0.025, green: 0.062, blue: 0.109, alpha: selection.isEmpty ? 0.20 : 0.53))
    ctx.fill(bounds)
    ctx.restoreGState()
    if !doc.selection.isEmpty {
      ctx.saveGState()
      ctx.translateBy(x: g.viewport.minX, y: g.viewport.minY)
      ctx.scaleBy(x: 1 / g.sx, y: 1 / g.sy)
      ctx.clip(to: doc.selection)
      drawMarks(in: ctx)
      if !sensitivePreview.isEmpty {
        ctx.setStrokeColor(CGColor(red: 1, green: 0.30, blue: 0.25, alpha: 1))
        ctx.setFillColor(CGColor(red: 1, green: 0.35, blue: 0.25, alpha: 0.23))
        ctx.setLineWidth(2 * g.sx)
        for region in sensitivePreview { ctx.fill(region); ctx.stroke(region) }
      }
      ctx.restoreGState()
    }
    if !selection.isEmpty {
      CaptureHUD.outline(focus, in: ctx, handles: gesture == nil && hover == nil && candidate == nil)
      CaptureHUD.sizeBadge(selection, screenRect: focus, safe: safe, window: hover?.title ?? (candidate == nil ? nil : "单击选取 · Tab 切换"), in: ctx)
      if doc.tool == .select, let mark = doc.chosen, gesture == nil, editing == nil {
        if mark.tool == .arrow {
          for p in [mark.start, mark.end] {
            let rect = CGRect(origin: g.viewPoint(p), size: .zero).expanded(3.5)
            ctx.setFillColor(CaptureTheme.teal.cgColor)
            ctx.fillEllipse(in: rect)
          }
        } else {
          CaptureHUD.outline(g.viewRect(mark.bounds).expanded(2), in: ctx, handles: mark.resizable, dotted: true)
        }
      }
    }
    if showLoupe {
      CaptureHUD.loupe(at: g.sample(point), geometry: g, image: doc.image, compact: gesture != nil,
                       format: format, inset: safe, avoid: avoiding, in: ctx)
    } else if active && doc.tool.privacy && doc.style(for: doc.tool).brush && doc.selection.contains(point) {
      let radius = doc.style(for: doc.tool).diameter * doc.scale / (2 * g.sx)
      let box = CGRect(origin: g.viewPoint(point), size: .zero).expanded(radius)
      ctx.setLineWidth(2)
      ctx.setStrokeColor(CGColor(gray: 0, alpha: 0.85))
      ctx.strokeEllipse(in: box)
      ctx.setStrokeColor(CGColor(gray: 1, alpha: 1))
      ctx.setLineWidth(1)
      ctx.strokeEllipse(in: box)
    }
  }

  private func drawMarks(in ctx: CGContext) {
    let crop = doc.selection
    if recordPreview {
      ctx.setFillColor(CGColor(gray: 0, alpha: 1))
      for mask in doc.privacy { ctx.fill(mask.bounds.expanded(1).integral) }
      return
    }
    guard !doc.marks.isEmpty else { preview = nil; return }
    let masking = gesture != nil && (gesture?.adjustingSelection == true || doc.chosen?.tool.privacy == true)
    // While a privacy stroke moves, use opaque placeholders and hide magnifiers.
    // Filtering the full image for every mouse sample causes stalls on 5K displays.
    if masking {
      for mask in doc.privacy { PrivacyRenderer.cover(mask, in: ctx) }
      for mark in doc.marks where !mark.tool.privacy && mark.tool != .lens {
        MarkupRenderer.draw(mark, in: ctx, crop: crop, protected: doc.image)
      }
      return
    }
    if previewVersion != doc.revision || previewCrop != crop || preview == nil {
      preview = PrivacyRenderer.render(doc.image, crop: crop, marks: doc.marks)
      previewVersion = doc.revision
      previewCrop = crop
    }
    guard let preview else {
      for mask in doc.privacy { PrivacyRenderer.cover(mask, in: ctx) }
      return
    }
    MarkupRenderer.draw(in: ctx, crop: crop, protected: preview, marks: doc.marks.filter { $0.id != editing })
    if let editing, let note = doc.chosen, note.tool == .note, editing == note.id,
       let input = editor?.annotation {
      let g = doc.geometry
      let tag = CGRect(between: g.imagePoint(input.frame.origin),
        and: g.imagePoint(CGPoint(x: input.frame.maxX, y: input.frame.maxY)))
      MarkupRenderer.draw(note, in: ctx, crop: crop, protected: preview, editingTag: tag)
    }
  }

  func location(_ event: NSEvent) -> CGPoint {
    doc.geometry.imagePoint(convert(event.locationInWindow, from: nil))
  }

  override func mouseEntered(with event: NSEvent) { mouseMoved(with: event) }

  private func invalidatePointer(at point: CGPoint) {
    let g = doc.geometry
    if showLoupe {
      let pixel = g.sample(point)
      let loupe = CaptureHUD.loupeRect(at: pixel, geometry: g, compact: gesture != nil, inset: safe, avoid: avoiding)
      setNeedsDisplay(loupe.expanded(32))
      setNeedsDisplay(CGRect(origin: g.viewPoint(pixel), size: .zero).expanded(16))
    } else if doc.tool.privacy && doc.style(for: doc.tool).brush {
      let radius = doc.style(for: doc.tool).diameter * doc.scale / (2 * g.sx)
      setNeedsDisplay(CGRect(origin: g.viewPoint(point), size: .zero).expanded(radius + 4))
    }
  }

  override func mouseMoved(with event: NSEvent) {
    guard let editor, !editor.busy else { return }
    if !active { editor.activate() }
    guard active else { return }
    let before = target?.id, oldRegion = candidate
    let next = location(event)
    if next != point {
      invalidatePointer(at: point)
      point = next
      invalidatePointer(at: point)
      if (windowMode && before != target?.id) || oldRegion != candidate { needsDisplay = true }
    }
    if windowMode { NSCursor.pointingHand.set() }
    else if showLoupe || doc.tool != .select { NSCursor.crosshair.set() }
    else if doc.selection.contains(point) { NSCursor.openHand.set() }
    else { NSCursor.crosshair.set() }
  }

  override func mouseDown(with event: NSEvent) { editor?.beginGesture(event) }
  override func mouseDragged(with event: NSEvent) { editor?.drag(event) }
  override func mouseUp(with event: NSEvent) { editor?.endGesture(event) }
  override func rightMouseDown(with event: NSEvent) { editor?.escape() }
  override func keyDown(with event: NSEvent) {
    if editor?.key(event) != true { super.keyDown(with: event) }
  }
  override func keyUp(with event: NSEvent) {
    if event.keyCode == 49 { editor?.space = false } else { super.keyUp(with: event) }
  }
}
