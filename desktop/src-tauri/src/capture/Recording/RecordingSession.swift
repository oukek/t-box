import AppKit
import SwiftUI
import ScreenCaptureKit

@available(macOS 12, *)
extension CaptureController {
  func record(_ editor: CaptureEditor) {
    guard #available(macOS 12.3, *), activity == nil, editor.live, let archive else { return }
    let selection = LiveSelection(editor)
    guard selection.pixels.width >= 32, selection.pixels.height >= 32 else {
      editor.notice("录屏选区至少需要 32 × 32 像素，请扩大选区。")
      return
    }
    let setup = RecordingSetup()
    setup.options = editor.settings.recording
    setup.close = { [weak editor] in editor?.clearAccessory() }
    setup.permissionPrompt = { [weak self, weak editor] visible in
      guard let self, let editor, !editor.closed else { return }
      editor.busy = visible
      for item in self.editors {
        if visible { item.panel.orderOut(nil) }
        else { item.panel.orderFrontRegardless() }
      }
      if !visible { editor.panel.makeKeyAndOrderFront(nil) }
    }
    setup.openSettings = { [weak self, weak setup, weak editor] in
      guard let self, let editor else { return }
      for current in self.editors { current.panel.orderOut(nil) }
      // The user can keep working in another application until the settings
      // visit expires. A later capture shortcut must restore all displays too.
      self.resumeRecordingSetup = { [weak self, weak setup, weak editor] in
        guard let self, let editor, !editor.closed else { return }
        self.resumeRecordingSetup = nil
        for item in self.editors { item.panel.orderFrontRegardless() }
        editor.panel.makeKeyAndOrderFront(nil)
        setup?.checkPermission()
      }
      MacSettings.open(.microphone, from: editor.panel) { [weak self] in self?.resumeRecordingSetup?() }
    }
    setup.start = { [weak self, weak editor] options in
      guard let self, let editor, !editor.closed, self.activity == nil else { return }
      editor.clearAccessory()
      self.editors.forEach { $0.panel.orderOut(nil) }
      let timer = CaptureCountdown(seconds: options.delay)
      self.countdown = timer
      timer.show(screen: selection.display.visibleFrame, recording: true) { [weak self, weak editor] success in
        guard let self, let editor, !editor.closed else { return }
        self.countdown = nil
        guard success else {
          self.editors.forEach { $0.panel.orderFrontRegardless() }
          editor.panel.makeKeyAndOrderFront(nil)
          editor.perform(.record)
          return
        }
        self.endEditing()
        let session = RecordingSession(owner: self, archive: archive, selection: selection, options: options)
        self.activity = session
        session.begin()
      }
    }
    editor.removeBar()
    editor.canvas.recordPreview = true
    editor.canvas.needsDisplay = true
    editor.barrier = { [weak self, weak editor] in
      self?.resumeRecordingSetup = nil
      setup.invalidate()
      editor?.canvas.recordPreview = false
      editor?.canvas.needsDisplay = true
      editor?.updateBar()
    }
    editor.show(RecordingSetupView(model: setup, size: selection.pixels.size,
                                   masked: !selection.masks.isEmpty, available: editor.canvas.safe.height),
                kind: "record", beside: true)
  }
}

@available(macOS 12.3, *)
@MainActor
final class RecordingSession: NSObject, CaptureActivity {
  private weak var owner: CaptureController?
  private let archive: MovieArchive
  private let selection: LiveSelection
  var display: CaptureDisplay { selection.display }
  private let options: MovieOptions
  private let model = RecordingControls()
  private let panel = CapturePanel(frame: .zero, level: .popUpMenu)
  private let border: CapturePanel
  private var engine: RecordingEngine?
  private var preparing: Task<Void, Never>?
  private var statusItem: NSStatusItem?
  private var secure = false
  private var ended = false

  init(owner: CaptureController, archive: MovieArchive, selection: LiveSelection, options: MovieOptions) {
    self.owner = owner
    self.archive = archive
    self.selection = selection
    self.options = options
    border = selection.border(recording: true)
    super.init()
  }

  func begin() {
    model.pause = { [weak self] in self?.togglePause() }
    model.stop = { [weak self] in self?.stop() }
    model.collapse = { [weak self] in self?.collapse() }
    panel.dismiss = { [weak self] in self?.collapse() }
    panel.host(RecordingBar(model: model, options: options, available: display.visibleFrame.width),
               centeredOn: selection.controlPoint, in: selection.display.visibleFrame)
    panel.onKey = { [weak self] event in
      guard !event.isARepeat else { return true }
      switch event.keyCode {
      case 49: self?.togglePause()
      case 36, 76: self?.stop()
      case 53: self?.collapse()
      default: return false
      }
      return true
    }
    border.orderFrontRegardless()
    panel.orderFrontRegardless()
    let hidden = (owner?.excluded ?? []).union([panel.captureID, border.captureID])
    preparing = Task { [weak self] in
      guard let self else { return }
      do {
        try await Task.sleep(nanoseconds: 150_000_000)
        let filter = try await selection.filter(excluding: hidden, controls: panel.captureID)
        try Task.checkCancellation()
        guard !self.ended, !self.model.finishing else { return }
        let engine = RecordingEngine(archive: self.archive, options: self.options, report: { [weak self] status in
          self?.update(status)
        }, ended: { [weak self, weak owner = self.owner] url, reason in
          self?.finished(url: url, reason: reason)
          // A locked or switched-out session may no longer own its UI. Only refresh
          // the current account's list after the media queue has closed the file.
          owner?.refreshRecovery()
        })
        self.engine = engine
        engine.start(filter: filter, region: selection.points, size: selection.pixels.size,
                     masks: selection.masks, target: selection.target)
      } catch {
        if !self.ended && !Task.isCancelled {
          self.finished(url: nil, reason: (error as? CaptureFailure)?.message ?? "无法开始录屏，请检查屏幕录制权限。")
        }
      }
    }
  }

  private func update(_ status: RecordingStatus) {
    guard !ended, !model.finishing else { return }
    model.status = status
    statusItem?.button?.title = (status.paused ? "Ⅱ " : "● ") + model.elapsed
  }

  private func togglePause() {
    guard !model.finishing, model.status.frames > 0 else { return }
    model.status.paused.toggle()
    engine?.pause(model.status.paused)
  }

  /// A temporary indicator exists only on demand, independent of the user's permanent
  /// menu-bar preference. Repeating the screenshot shortcut also raises the controls.
  private func collapse() {
    guard !model.finishing, statusItem == nil else { return }
    let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    item.button?.title = "● " + model.elapsed
    item.button?.toolTip = "方舟录屏 · 点击显示录制控制条"
    item.button?.target = self
    item.button?.action = #selector(raise)
    guard item.button != nil else { NSStatusBar.system.removeStatusItem(item); return }
    statusItem = item
    panel.orderOut(nil)
  }

  @objc func raise() {
    if let item = statusItem { NSStatusBar.system.removeStatusItem(item); statusItem = nil }
    if !ended { panel.makeKeyAndOrderFront(nil) }
  }

  func interrupt(reason: String, privateSession: Bool) {
    if privateSession {
      secure = true
      removeWindows()
    }
    stop(reason: reason)
  }

  private func stop(reason: String? = nil) {
    guard !model.finishing, !ended else { return }
    model.finishing = true
    preparing?.cancel()
    if let engine { engine.stop(reason) }
    else { finished(url: nil, reason: reason) }
  }

  private func removeWindows() {
    if let item = statusItem { NSStatusBar.system.removeStatusItem(item); statusItem = nil }
    panel.close()
    border.close()
  }

  private func finished(url: URL?, reason: String?) {
    guard !ended else { return }
    ended = true
    engine = nil
    removeWindows()
    guard !secure, let owner, owner.activity === self else { return }
    owner.activity = nil
    if let url, let item = archive.pending().first(where: { $0.url == url }) {
      if let reason { owner.pendingMovie(item, reason: reason) }
      else { owner.saveMovie(item) }
    } else if let reason {
      owner.showMessage(title: "录屏未完成", detail: reason, icon: "video.slash", actions: [
        .init("关闭") {}, .init("重新选择", CaptureTheme.mint) { [weak owner] in owner?.begin(.record) },
      ])
    }
  }
}
