import AppKit

/// A selection helper can send a synthetic Cmd-C on mouse-up and restore
/// the previous clipboard afterwards. That is not confirmation of a capture.
/// Only inspect events already delivered to this editor. No global key tap.
struct CaptureSelectionInput {
  private static let postedCopyGuard: TimeInterval = 0.65
  private var selectedAt: TimeInterval?

  mutating func selected(_ event: NSEvent) {
    selectedAt = event.timestamp
  }

  func isAfterSelection(_ event: NSEvent) -> Bool {
    selectedAt.map { event.timestamp > $0 } ?? true
  }

  func acceptsCopy(_ event: NSEvent) -> Bool {
    guard event.type == .keyDown, !event.isARepeat,
          event.modifierFlags.intersection([.command, .shift, .option, .control]) == .command else { return false }
    guard let selectedAt else { return true }
    let elapsed = event.timestamp - selectedAt
    guard elapsed > 0 else { return false }
    // A process can post both modifier transitions and events created with
    // .hidSystemState. Neither proves that the user pressed Cmd-C. Accept
    // system keyboard events immediately and allow remappers after the drag.
    return elapsed > Self.postedCopyGuard ||
      event.cgEvent?.getIntegerValueField(.eventSourceUnixProcessID) == 0
  }
}

@available(macOS 12, *)
extension CaptureEditor {
  func beginGesture(_ event: NSEvent) {
    if !canvas.active { activate() }
    guard canvas.active, !closed, !busy, !hasModalAccessory else { return }
    panel.makeFirstResponder(canvas)
    if annotation != nil { finishText(true); return }
    if canvas.picking { pick(at: canvas.location(event)); return }
    if accessory != nil {
      clearAccessory()
      return
    }
    let point = canvas.location(event)
    canvas.point = point
    if let target = canvas.target {
      pointerSelection.selected(event)
      doc.selectArea(target.rect, window: target)
      canvas.windowMode = false
      intent = .screenshot
      updateBar()
      canvas.needsDisplay = true
      return
    }
    if event.clickCount >= 2, doc.tool == .select,
       let mark = doc.marks.reversed().first(where: { $0.tool.isText && $0.textRect.contains(point) }) {
      doc.begin()
      doc.selected = mark.id
      editText(mark)
      return
    }
    clickRegion = event.modifierFlags.contains(.option) ? nil : canvas.candidate
    let gesture = EditingGesture(at: point, document: doc, pan: space)
    canvas.gesture = gesture
    if gesture.adjustingSelection { customBar = nil }
    removeBar()
    canvas.needsDisplay = true
  }

  func drag(_ event: NSEvent) {
    guard let gesture = canvas.gesture else { return }
    let point = canvas.location(event)
    canvas.point = point
    gesture.update(point, shift: event.modifierFlags.contains(.shift), space: space)
    canvas.needsDisplay = true
  }

  func endGesture(_ event: NSEvent) {
    guard let gesture = canvas.gesture else {
      // Window selection commits on mouseDown, even if the pointer is held
      // for a long time. A helper may still post its copy on mouseUp.
      if doc.state.window != nil { pointerSelection.selected(event) }
      return
    }
    canvas.gesture = nil
    let end = canvas.location(event)
    let text = gesture.finish(at: end, shift: event.modifierFlags.contains(.shift))
    if let clickRegion, doc.selection.isEmpty, end.distance(gesture.start) <= 2 * doc.geometry.sx {
      let window = canvas.targets.first { $0.rect.contains(gesture.start) }
      doc.selectArea(clickRegion, window: window)
    }
    clickRegion = nil
    canvas.needsDisplay = true
    if let text { editText(text); return }
    if !doc.selection.isEmpty { pointerSelection.selected(event) }
    updateBar()
    guard !doc.selection.isEmpty else { return }
    canvas.windowMode = false
    let next = intent
    intent = .screenshot
    completeSelection(next)
  }

  func editText(_ mark: CaptureMark) {
    removeBar()
    canvas.editing = mark.id
    let rect = doc.geometry.viewRect(mark.textRect)
    let crop = doc.geometry.viewRect(doc.selection)
    let note = mark.tool == .note
    let font = NSFont.systemFont(ofSize: max(11, mark.style.font * mark.scale / doc.geometry.sx), weight: mark.weight)
    let width = min(max(crop.width, 130), 280 * mark.scale / doc.geometry.sx + 16)
    let frame = CGRect(origin: rect.origin, size: CGSize(width: width, height: max(rect.height, font.pointSize + 18)))
      .placed(in: crop.width < 130 || crop.height < 50 ? canvas.safe : crop)
    let text = AnnotationInput(frame: frame, color: note ? mark.style.color.contrast : mark.style.color.color, font: font)
    text.wantsLayer = true
    text.layer?.cornerRadius = 8
    let backdrop = mark.style.color.contrast == NSColor.black ? CaptureHUD.ink : NSColor.white
    text.layer?.backgroundColor = note ? mark.style.color.color.cgColor : backdrop.cgColor
    text.layer?.borderWidth = 1
    text.layer?.borderColor = CaptureHUD.mint.cgColor
    text.string = mark.text
    text.finish = { [weak self] confirm in self?.finishText(confirm) }
    text.textChanged = { [weak self, weak text] _ in
      guard let self, let text, let layout = text.layoutManager, let container = text.textContainer else { return }
      layout.ensureLayout(for: container)
      let height = min(self.canvas.safe.height, max(font.pointSize + 18, ceil(layout.usedRect(for: container).height) + 14))
      text.frame = CGRect(origin: text.frame.origin, size: CGSize(width: width, height: height)).placed(in: self.canvas.safe)
      if note { self.canvas.needsDisplay = true }
    }
    canvas.addSubview(text)
    annotation = text
    panel.makeFirstResponder(text)
    text.setSelectedRange(NSRange(location: (mark.text as NSString).length, length: 0))
    canvas.needsDisplay = true
  }

  func finishText(_ confirm: Bool) {
    guard let input = annotation else { return }
    let value = input.string.trimmingCharacters(in: .whitespacesAndNewlines)
    annotation = nil
    input.removeFromSuperview()
    canvas.editing = nil
    if confirm, !value.isEmpty, var mark = doc.chosen {
      mark.text = value
      let tag = mark.textRect.placed(in: doc.selection)
      if mark.tool == .note { mark.label = tag.origin }
      else { mark.start = tag.origin }
      doc.replace(mark)
      doc.commit()
    } else { doc.cancel() }
    panel.makeFirstResponder(canvas)
    canvas.needsDisplay = true
    updateBar()
  }

  func escape() {
    if annotation != nil { finishText(false); return }
    if canvas.gesture != nil {
      doc.cancel()
      canvas.gesture = nil
    } else if canvas.picking {
      canvas.picking = false
    } else if accessory != nil {
      clearAccessory()
    } else if canvas.windowMode || intent != .screenshot {
      canvas.windowMode = false
      intent = .screenshot
    } else {
      delegate?.endEditing()
      return
    }
    canvas.needsDisplay = true
    updateBar()
  }

  func key(_ event: NSEvent) -> Bool {
    guard !closed else { return false }
    if let input = panel.firstResponder as? NSTextView {
      if input.hasMarkedText() { return false }
      if event.keyCode == 53 { escape(); return true }
      if event.modifierFlags.contains(.command), [36, 76].contains(event.keyCode), let recognition {
        recognition.copy?(recognition.text)
        return true
      }
      return false
    }
    let flags = event.modifierFlags.intersection([.command, .shift, .option, .control])
    let key = event.charactersIgnoringModifiers?.lowercased() ?? ""
    let shift = flags.contains(.shift)
    if event.keyCode == 53 { if !event.isARepeat { escape() }; return true }
    if busy || hasModalAccessory { return true }
    if event.keyCode == 48, canvas.candidate != nil, accessory == nil {
      canvas.regionIndex = (canvas.regionIndex + (shift ? -1 : 1) + canvas.regions.count) % canvas.regions.count
      canvas.needsDisplay = true
      return true
    }
    if event.keyCode == 49 {
      if doc.selection.isEmpty && canvas.gesture == nil { if !event.isARepeat { perform(.window) } }
      else { space = true }
      return true
    }
    if canvas.gesture != nil { return true }
    if flags.contains(.command) {
      if event.isARepeat { return true }
      if let model = recognition {
        if [36, 76].contains(event.keyCode) { model.copy?(model.text) }
        return true
      }
      switch key {
      case "a": perform(.selectAll)
      case "z": perform(shift ? .redo : .undo)
      case "d": perform(.mark(.duplicate))
      case "[": perform(.mark(.backward))
      case "]": perform(.mark(.forward))
      case "c":
        if pointerSelection.acceptsCopy(event) { perform(.copy) }
      case "s": perform(shift ? .compose(.format) : .save)
      case "r" where shift: perform(.reselect)
      default: return false
      }
      return true
    }
    if flags.contains(.control) || flags.contains(.option) { return false }
    if accessoryKind == "recognize" { return true }
    if [123, 124, 125, 126].contains(event.keyCode) {
      let step: CGFloat = shift ? 10 : 1
      let delta = CGPoint(x: event.keyCode == 123 ? -step : event.keyCode == 124 ? step : 0,
                          y: event.keyCode == 126 ? -step : event.keyCode == 125 ? step : 0)
      if doc.selection.isEmpty || canvas.picking {
        canvas.point = doc.geometry.sample(canvas.point.adding(delta))
      } else {
        clearAccessory()
        doc.nudge(delta)
        updateBar()
      }
      canvas.needsDisplay = true
      return true
    }
    if event.isARepeat { return true }
    if [36, 76].contains(event.keyCode) {
      if canvas.picking { pick(at: canvas.point) }
      else if accessory != nil { clearAccessory() }
      else if !doc.selection.isEmpty, pointerSelection.isAfterSelection(event) { perform(.copy) }
      return true
    }
    if key == "s" { perform(.size); return true }
    if key == "?" || key == "/" { perform(.help); return true }
    if doc.selection.isEmpty {
      if key == "w" { perform(.window) }
      else if key == "u" { perform(.timer) }
      else if key == "g" { perform(.record) }
      else if key == "x" { intent = .text; updateBar() }
      else if key == "c" { copyColor(settings.format, keep: shift) }
      else if let n = [UInt16(18), 19, 20, 21].firstIndex(of: event.keyCode), let format = CaptureColor.Format(rawValue: n) {
        copyColor(format, keep: shift)
      }
      return true
    }
    if let tool = CaptureTool(rawValue: key) { perform(.tool(tool)); return true }
    if [51, 117].contains(event.keyCode) {
      clearAccessory()
      doc.delete()
      canvas.needsDisplay = true
      updateBar()
      return true
    }
    switch key {
    case ",": perform(.style)
    case "e": perform(.document(.table))
    case "z": perform(.compose(.frame))
    case "j" where shift: perform(.compose(.layout))
    case "k": perform(.document(.protect))
    case "u": perform(.document(.translate))
    case "i": perform(.pick)
    case "x": perform(.recognize(false))
    case "q": perform(.recognize(true))
    case "y": perform(.pin)
    case "g": perform(.record)
    case "j": perform(.scroll)
    default: return false
    }
    return true
  }

  private func copyColor(_ format: CaptureColor.Format, keep: Bool) {
    guard let color = doc.image.pixel(at: doc.geometry.sample(canvas.point)) else { return }
    let value = color.formatted(format)
    guard delegate?.writeCapture(Data(value.utf8), type: .string) == true else { notice("无法复制颜色，请重试"); return }
    canvas.format = format
    settings.format = format
    canvas.needsDisplay = true
    if keep { notice("已复制 " + value, duration: 1.1) } else { delegate?.endEditing() }
  }

  private func pick(at point: CGPoint) {
    guard let color = doc.image.pixel(at: doc.geometry.sample(point)) else { return }
    var next = doc.style
    next.color = color
    doc.updateStyle(next)
    settings.styles = doc.styles
    canvas.picking = false
    canvas.needsDisplay = true
    updateBar()
  }
}
