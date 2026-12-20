import AppKit
@preconcurrency import ScreenCaptureKit

private actor ScrollFrames {
  private let stitcher = ScrollStitcher()
  func add(_ image: CGImage) -> (ScrollStitcher.Result, ScrollStitcher.Summary?) {
    let result = stitcher.add(image)
    return (result, result == .added ? stitcher.summary : nil)
  }
  func undo() -> ScrollStitcher.Summary { stitcher.undo(); return stitcher.summary }
  func result() -> CGImage? { stitcher.render() }
}

@available(macOS 12, *)
extension CaptureController {
  func scroll(_ editor: CaptureEditor) {
    guard #available(macOS 12.3, *), activity == nil, editor.live else { return }
    let selection = LiveSelection(editor)
    guard selection.pixels.width >= 72, selection.pixels.height >= 90 else {
      editor.notice("请扩大滚动区域，尽量只框住可滚动的内容")
      return
    }
    guard selection.pixels.width * selection.pixels.height <= 24_000_000 else {
      editor.notice("选区过大，请缩小后重试")
      return
    }
    endEditing()
    let scroll = ScrollSession(selection, owner: self)
    activity = scroll
    scroll.start()
  }
}

@available(macOS 12.3, *)
@MainActor
private final class ScrollSession: CaptureActivity {
  private let selection: LiveSelection
  var display: CaptureDisplay { selection.display }
  private weak var owner: CaptureController?
  private let model = ScrollModel()
  private let border: CapturePanel
  private let controls = CapturePanel(frame: .zero, level: .popUpMenu)
  private var preview: CapturePanel?
  private let frames = ScrollFrames()
  private var task: Task<Void, Never>?
  private var active = true
  private var revision = 0
  private var wasInterrupted = false

  init(_ selection: LiveSelection, owner: CaptureController) {
    self.selection = selection
    self.owner = owner
    border = selection.border(recording: false)
  }

  func start() {
    model.send = { [weak self] action in self?.handle(action) }
    let visible = selection.display.visibleFrame
    controls.host(ScrollPanel(model: model, height: min(320, max(100, visible.height - 265))),
                  centeredOn: selection.sidePoint, in: visible)
    controls.dismiss = { [weak self] in self?.handle(.close) }
    controls.onKey = { [weak self] event in
      if event.keyCode == 53 { self?.handle(.close); return true }
      if event.keyCode == 49 { self?.handle(self?.model.paused == true ? .resume : .pause); return true }
      return false
    }
    border.orderFrontRegardless()
    controls.orderFrontRegardless()
    run()
  }

  private func run() {
    guard active, !wasInterrupted else { return }
    model.paused = false
    model.status = "在框内向下滚动，每次保留一部分重叠。"
    let hidden = (owner?.excluded ?? []).union([controls.captureID, border.captureID])
    revision &+= 1
    let ticket = revision
    task?.cancel()
    task = Task { [weak self] in
      guard let self else { return }
      do {
        try await Task.sleep(nanoseconds: 125_000_000)
        let filter = try await self.selection.filter(excluding: hidden, controls: self.controls.captureID)
        var misses = 0
        while !Task.isCancelled, self.active, !self.model.paused, ticket == self.revision {
          guard CGPreflightScreenCaptureAccess(), self.selection.unchanged() else {
            self.interrupt(reason: "屏幕权限或目标窗口已变化，已保留完成部分。", privateSession: false)
            return
          }
          let image = try await ScreenSource.capture(filter: filter, pixels: self.selection.pixels.size, region: self.selection.points)
          guard ticket == self.revision, self.active else { return }
          guard self.selection.unchanged() else {
            self.interrupt(reason: "目标窗口发生变化，已保留完成部分。", privateSession: false)
            return
          }
          let (result, summary) = await self.frames.add(image)
          guard self.active else { return }
          if let summary { self.model.summary = summary }
          guard ticket == self.revision else { return }
          if result == .ambiguous { misses += 1 } else { misses = 0 }
          if result == .added { self.model.status = "已拼接。继续向下滚动，或完成后标注。" }
          if result == .limit {
            self.pause("已达到长图上限，请保存现有内容或撤回一段。")
            return
          }
          if misses >= 2 {
            self.pause("无法可靠对齐。请稍微向上滚，再点继续拼接。")
            return
          }
          try await Task.sleep(nanoseconds: 310_000_000)
        }
      } catch {
        if self.active && ticket == self.revision && !Task.isCancelled {
          self.pause("读取画面失败，请检查屏幕权限后重试。")
        }
      }
    }
  }

  private func pause(_ reason: String) {
    revision &+= 1
    task?.cancel()
    task = nil
    model.paused = true
    model.status = reason
  }

  private func handle(_ action: ScrollModel.Action) {
    guard active, !model.busy, preview == nil else { return }
    switch action {
    case .pause: pause("已暂停，滚动到合适位置后可继续。")
    case .resume: run()
    case .preview:
      pause("已暂停采集。检查拼接位置后，可继续向下滚动。")
      model.busy = true
      Task {
        let image = await frames.result()
        model.busy = false
        guard active else { return }
        if let image { showPreview(image) }
        else { model.status = "无法生成完整预览，请撤回一段后重试。" }
      }
    case .undo:
      pause("已撤回。请滚回上一段附近，再继续拼接。")
      model.busy = true
      Task {
        self.model.summary = await frames.undo()
        self.model.busy = false
      }
    case .close: finish()
    case .save, .finish:
      pause("正在合成长图…")
      model.busy = true
      Task {
        guard let image = await frames.result(), self.active, let owner else {
          model.busy = false
          model.status = "合成失败，请撤回一段后重试。"
          return
        }
        finish()
        let display = owner.preferredScreen.flatMap(CaptureDisplay.init) ?? selection.display
        owner.present([FrozenScreen(display: display, image: image, windows: [])], live: false, intent: .screenshot)
        if case .save = action { owner.editors.first?.perform(.save) }
      }
    }
  }

  private func showPreview(_ image: CGImage) {
    let area = controls.screen?.visibleFrame ?? display.visibleFrame
    let size = CGSize(width: min(850, area.width - 64), height: min(830, area.height - 164))
    let panel = CapturePanel(frame: .zero, level: .popUpMenu)
    preview = panel
    let back: () -> Void = { [weak self] in
      guard let self else { return }
      self.closePreview()
      self.raise()
    }
    panel.host(ScrollPreview(image: image, size: size, close: back), centeredOn: area.center, in: area)
    panel.dismiss = back
    panel.onKey = { event in
      if event.keyCode == 53 { back(); return true }
      return false
    }
    controls.orderOut(nil)
    panel.makeKeyAndOrderFront(nil)
  }

  private func closePreview() {
    preview?.close()
    preview?.contentView = nil
    preview = nil
  }

  private func finish() {
    active = false
    task?.cancel()
    task = nil
    controls.close()
    border.close()
    closePreview()
    if owner?.activity === self { owner?.activity = nil }
  }

  func raise() { (preview ?? controls).makeKeyAndOrderFront(nil) }
  func interrupt(reason: String, privateSession: Bool) {
    if privateSession || model.summary == nil { finish(); return }
    pause(reason)
    closePreview()
    border.orderOut(nil)
    wasInterrupted = true
    model.stopped = true
    if let screen = owner?.preferredScreen { controls.setFrame(controls.frame.placed(in: screen.visibleFrame), display: true) }
    controls.orderFrontRegardless()
  }
}
