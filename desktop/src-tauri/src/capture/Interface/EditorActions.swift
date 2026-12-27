import SwiftUI

@available(macOS 12, *)
extension CaptureEditor {
  func perform(_ action: CaptureAction) {
    guard !closed, !busy, canvas.gesture == nil, annotation == nil else { return }
    if hasModalAccessory {
      guard case .clearPanel = action else { return }
    }
    let prior = accessoryKind
    switch action {
    case .recognize(false), .document: clearAccessory(keepingRecognition: true)
    default: clearAccessory()
    }
    let send: (CaptureAction) -> Void = { [weak self] in self?.perform($0) }
    defer { canvas.needsDisplay = true }
    switch action {
    case .compose(let mode): compose(mode); return
    case .document(let tool): analyze(tool); return
    case .size:
      show(SelectionSizePanel(doc: doc, apply: { [weak self] w, h, lock in
        guard let self, self.doc.applySize(width: w, height: h, lock: lock) else { return }
        self.canvas.windowMode = false
        self.customBar = nil
        self.clearAccessory()
        self.updateBar()
        self.canvas.needsDisplay = true
        let next = self.intent
        self.intent = .screenshot
        self.completeSelection(next)
      }, close: { send(.clearPanel) }), kind: "size", centered: true)
      return
    case .clearPanel: break
    case .cancel: delegate?.endEditing()
    case .window:
      guard live, doc.selection.isEmpty else { return }
      canvas.windowMode.toggle()
      intent = canvas.windowMode ? .window : .screenshot
    case .timer:
      guard live else { return }
      if prior != "timer" {
        show(CaptureCard(padding: 11) {
          HStack(spacing: 8) {
            Label("延时截图", systemImage: "timer")
            ForEach([3, 5, 10], id: \.self) { delay in
              Button("\(delay) 秒") { send(.delay(delay)) }.buttonStyle(CaptureButtonStyle(compact: true))
            }
          }
        }, kind: "timer")
      }
      return
    case .delay(let value):
      if live { delegate?.delay(value) }
    case .selectAll:
      doc.selectArea(doc.image.extent)
      canvas.windowMode = false
      customBar = nil
      let next = intent
      intent = .screenshot
      updateBar()
      completeSelection(next)
      return
    case .reselect:
      customBar = nil
      doc.selectArea(.zero, ratio: doc.ratio)
      canvas.updateRegions()
    case .help:
      if prior != "help" { show(CaptureHelp { send(.clearPanel) }, kind: "help", centered: true) }
      return
    case .settings:
      if prior != "settings" { showSettings() }
      return
    case .mark(let operation):
      guard let mark = doc.chosen, !mark.tool.privacy else { notice("先用 V 选择要调整的标注"); return }
      doc.edit(operation)
    case .sequence(let number):
      doc.setSequence(number)
      showStyle()
      return
    case .tool(let tool):
      if doc.tool == tool && tool != .select { perform(.style); return }
      doc.use(tool)
    case .more:
      if prior != "more" { show(CaptureMore(live: live, send: send), kind: "more", centered: canvas.safe.height < 500) }
      return
    case .style:
      if prior != "style" { showStyle() }
      return
    case .change(let style):
      if let chosen = doc.chosen, chosen.tool.privacy, chosen.style.brush != style.brush {
        // Switching between a rectangle and a stroke affects future marks only.
        // Reinterpreting an existing mask could expose pixels it was meant to hide.
        doc.use(chosen.tool)
      }
      doc.updateStyle(style)
      settings.styles = doc.styles
      updateBar()
      showStyle()
      return
    case .pick:
      canvas.picking = true
      notice("点击吸取原图颜色 · Esc 返回")
    case .undo, .redo:
      if case .undo = action { doc.undo() } else { doc.undo(redo: true) }
    case .recognize(let qr): recognize(qr); return
    case .record:
      guard live else { notice("录屏需要先从屏幕框选区域"); return }
      if doc.selection.isEmpty {
        canvas.windowMode = false
        intent = .record
        notice("拖动选择录屏范围，或按 ⌘A 录制全屏")
      } else { delegate?.record(self); return }
    case .scroll:
      guard live else { notice("长截图需要先从屏幕框选区域"); return }
      if !doc.marks.isEmpty {
        notice("长截图会重新采集滚动区域，请在完成拼接后再标注")
        return
      }
      delegate?.scroll(self)
      return
    case .copy, .pin, .save: output(action); return
    }
    updateBar()
  }

  func showStyle() {
    show(StylePalette(tool: doc.currentTool, style: doc.style, editing: doc.chosen != nil,
                      sequence: doc.chosen?.number ?? doc.state.lastNumber + 1,
                      send: { [weak self] in self?.perform($0) }), kind: "style")
  }

  private func showSettings() {
    show(CapturePreferences(settings: settings) { [weak self] in
      guard let self else { return }
      self.canvas.format = self.settings.format
      self.prepareRegions()
      self.canvas.needsDisplay = true
      self.clearAccessory()
    }, kind: "settings", centered: true)
  }

  private func recognize(_ qr: Bool) {
    guard !doc.selection.isEmpty else { return }
    let model = RecognitionModel()
    recognition = model
    model.qr = qr
    model.tool = { [weak self, weak model] action in
      guard let self, let model, self.recognition === model, !self.closed else { return }
      let page = self.reader.page
      self.clearAccessory()
      self.analyze(action, page: page, editedText: model.text)
    }
    model.close = { [weak self] in self?.clearAccessory() }
    model.retry = { [weak self] in self?.perform(.recognize(qr)) }
    model.copy = { [weak self] value in
      guard let self, !self.closed, !value.isEmpty else { return }
      if self.delegate?.writeCapture(Data(value.utf8), type: .string) == true {
        self.delegate?.endEditing()
      } else { self.notice("无法复制文字，请重试") }
    }
    show(RecognitionPanel(model: model), kind: "recognize", beside: true)
    let revision = doc.revision
    reader.start(image: doc.image, state: doc.state, qr: qr) { [weak self, weak model] result in
      guard let self, !self.closed, self.doc.revision == revision, let model, self.recognition === model else { return }
      if case .text(let text) = result { model.text = text }
      model.result = result
    }
  }

  private func output(_ action: CaptureAction) {
    guard !doc.selection.isEmpty else { return }
    busy = true
    renderTicket &+= 1
    let ticket = renderTicket, image = doc.image, state = doc.state
    notice("正在处理图片…", duration: 0)
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      let output = MarkupRenderer.flatten(image, state: state)
      let data: Data?
      data = output.flatMap(CaptureImage.png)
      DispatchQueue.main.async { [weak self] in
        guard let self, !self.closed, ticket == self.renderTicket else { return }
        self.toast?.removeFromSuperview()
        self.busy = false
        guard let output else { self.notice("无法合成图片，请缩小选区重试"); return }
        if case .pin = action {
          if let data { self.delegate?.completed(data, on: self.display, showPreview: false) }
          self.delegate?.pin(output, at: self.doc.geometry.globalRect(state.selection))
          return
        }
        guard let data else { self.notice("无法生成 PNG，请缩小选区重试"); return }
        if case .save = action { self.delegate?.saveCapture(data, from: self); return }
        self.copyResult(data)
      }
    }
  }

  // Keep the editor alive across a short pasteboard handoff. A selection
  // service restoring its old data must not leave just a success thumbnail.
  func copyResult(_ png: Data, composition session: CompositionSession? = nil) {
    guard !closed, !busy, composition === session, let delegate else { return }
    guard let write = delegate.publishCapture(png, type: .png) else {
      copyFailed(replaced: false)
      return
    }
    busy = true
    session?.busy = true
    let ticket = renderTicket
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) { [weak self] in
      guard let self, !self.closed, self.renderTicket == ticket else { return }
      self.busy = false
      session?.busy = false
      guard self.composition === session else { return }
      guard write.isCurrent else { self.copyFailed(replaced: true); return }
      self.delegate?.endEditing()
      self.delegate?.completed(png, on: self.display, showPreview: true)
    }
  }

  private func copyFailed(replaced: Bool) {
    let reason = replaced ? "剪贴板已被其他内容替换" : "未能复制图片"
    if let composition {
      composition.error = reason + "，请重试或另存为文件。"
      return
    }
    show(CaptureMessage(title: reason, detail: "标注和选区已保留，可以重试或另存为 PNG。", actions: [
      .init("继续编辑") { [weak self] in self?.clearAccessory() },
      .init("另存为…") { [weak self] in self?.perform(.save) },
      .init("重试复制", CaptureTheme.mint) { [weak self] in self?.perform(.copy) },
    ]), kind: "retry", centered: true)
  }
}
