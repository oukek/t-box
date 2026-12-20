import SwiftUI
import UniformTypeIdentifiers

@available(macOS 12, *)
extension CaptureEditor {
  func completeSelection(_ next: CaptureShortcut) {
    switch next {
    case .text, .qr: perform(.recognize(next == .qr))
    case .translate: perform(.document(.translate))
    case .protect: perform(.document(.protect))
    case .table: perform(.document(.table))
    case .scroll: perform(.scroll)
    case .record: perform(.record)
    default: break
    }
  }

  func analyze(_ action: DocumentAction, page: RecognizedPage? = nil, editedText: String? = nil) {
    guard !doc.selection.isEmpty else { return }
    let model = DocumentReview(action, request: delegate?.translation)
    review = model
    let revision = doc.revision
    model.close = { [weak self] in self?.clearAccessory() }
    model.retry = { [weak self, weak model] in
      guard let self, let model, self.review === model, !self.closed else { return }
      self.clearAccessory()
      self.perform(.document(action))
    }
    model.redact = { [weak self, weak model] regions in
      guard let self, let model, self.review === model, self.doc.revision == revision, !regions.isEmpty else { return }
      self.doc.redact(regions)
      self.clearAccessory()
      self.updateBar()
      self.notice("已遮挡 \(regions.count) 处 · 请核对是否有遗漏")
    }
    model.highlight = { [weak self, weak model] areas in
      guard let self, let model, self.review === model else { return }
      self.canvas.sensitivePreview = areas
    }
    model.copy = { [weak self, weak model] value in
      guard let self, let model, self.review === model, !value.isEmpty else { return }
      if self.delegate?.writeCapture(Data(value.utf8), type: .string) == true { self.delegate?.endEditing() }
      else { self.notice("无法复制，请重试") }
    }
    model.save = { [weak self, weak model] cells in
      guard let self, let model, self.review === model else { return }
      model.loading = true
      Task { [weak self, weak model] in
        let data = await Task.detached(priority: .userInitiated) { try? CaptureSpreadsheet.workbook(cells) }.value
        guard let self, let model, self.review === model, !self.closed else { return }
        model.loading = false
        guard let data, let type = UTType(filenameExtension: "xlsx") else { self.notice("导出失败，请检查表格大小"); return }
        self.delegate?.export(data, type: type, name: "方舟截图表格.xlsx", from: self, done: nil)
      }
    }
    let size = CGSize(width: min(action == .table ? 640 : action == .translate ? 388 : 324, canvas.safe.width - 38),
                      height: min(action == .protect ? 348 : 485, canvas.safe.height - 38))
    show(DocumentPanel(model: model, size: size), kind: "document", beside: true, centered: action == .table)
    let finish: (RecognizedPage) -> Void = { [weak self, weak model] recognized in
      guard let self, let model, self.review === model, self.doc.revision == revision else { return }
      if action == .table {
        self.reader.refineTable(recognized, image: self.doc.image, state: self.doc.state) { [weak self, weak model] table in
          guard let self, let model, self.review === model, self.doc.revision == revision else { return }
          model.complete(table)
        }
      } else { model.complete(recognized, editedText: editedText) }
    }
    if let page { finish(page); return }
    reader.start(image: doc.image, state: doc.state, qr: false) { [weak self, weak model] result in
      guard let self, let model, self.review === model, !self.closed, self.doc.revision == revision else { return }
      if case .failed(let error) = result { model.complete(self.reader.page, error: error) }
      else { finish(self.reader.page) }
    }
  }
}
