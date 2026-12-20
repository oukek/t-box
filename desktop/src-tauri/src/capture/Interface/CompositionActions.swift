import AppKit

@available(macOS 12, *)
extension CaptureEditor {
  func compose(_ mode: CompositionMode, loaded: [CompositionItem]? = nil) {
    guard !doc.selection.isEmpty, !closed else { return }
    let session = CompositionSession(mode: mode)
    composition = session
    session.add = { [weak self, weak session] in
      guard let self, let session, self.composition === session else { return }
      self.delegate?.chooseImages(for: self, session: session)
    }
    session.close = { [weak self] in self?.clearAccessory() }
    session.finish = { [weak self, weak session] action, image, png, file in
      guard let self, let session, self.composition === session, !self.closed else { return }
      switch action {
      case .edit: self.delegate?.editResult(image, from: self)
      case .save:
        if let file { self.delegate?.saveCapture(file, from: self, format: session.format, finalPNG: png) }
      case .copy:
        guard let png, self.delegate?.writeCapture(png, type: .png) == true else {
          session.error = "无法复制，请重试或另存为文件。"
          return
        }
        self.delegate?.endEditing()
        self.delegate?.completed(png, on: self.display, showPreview: true)
      }
    }
    let size = CGSize(width: min(846, canvas.safe.width - 38), height: min(506, canvas.safe.height - 38))
    show(CompositionPanel(model: session, size: size), kind: "composition", centered: true)
    if let loaded { session.append(loaded); return }
    let image = doc.image, state = doc.state
    session.busy = true
    Task { [weak self, weak session] in
      let safe = await Task.detached(priority: .userInitiated) { MarkupRenderer.flatten(image, state: state) }.value
      guard let self, let session, self.composition === session, !self.closed else { return }
      session.busy = false
      guard let safe else { session.error = "无法合成图片，请返回后缩小选区。"; return }
      session.append([CompositionItem(image: safe, name: "当前选区")])
    }
  }
}
