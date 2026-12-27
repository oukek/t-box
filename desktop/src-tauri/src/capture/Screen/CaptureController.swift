import AppKit
import SwiftUI

@available(macOS 12, *)
@MainActor
protocol CaptureActivity: AnyObject {
  var display: CaptureDisplay { get }
  func raise()
  func interrupt(reason: String, privateSession: Bool)
}

/// The sole owner of screen data. Entry points can request the interactive UI, never a pixel buffer.
/// Every asynchronous completion is tied to an editor or generation and an account-scoped archive.
@available(macOS 12, *)
@MainActor
final class CaptureController: NSObject, CaptureEditorDelegate {
  var translation: TranslationRequest?
  var write: ((Data, NSPasteboard.PasteboardType) -> CapturePasteboardWrite?)?
  var recoveryChanged: ((Bool) -> Void)?
  var visibilityChanged: ((Bool) -> Void)?
  private func publishVisibility() {
    // Teardown and handoff (freeze → editor → recording) can happen in one run-loop turn.
    if screenTask != nil || !editors.isEmpty || activity != nil || countdown != nil {
      visibilityChanged?(true)
    } else {
      DispatchQueue.main.async { [weak self] in
        guard let self, self.screenTask == nil, self.editors.isEmpty, self.activity == nil, self.countdown == nil else { return }
        self.visibilityChanged?(false)
      }
    }
  }
  private(set) var settings: CaptureSettings?
  private(set) var generation = 0
  var activity: CaptureActivity? { didSet { publishVisibility() } }
  var history: CaptureHistory?
  var thumbnail: CaptureThumbnail?
  var savePanel: NSSavePanel?
  var message: CapturePanel?
  var countdown: CaptureCountdown? { didSet { publishVisibility() } }
  var editors = [CaptureEditor]() { didSet { publishVisibility() } }
  var resumeRecordingSetup: (() -> Void)?
  var pins = [UUID: PinnedCapture]()
  var screenTask: Task<Void, Never>? { didSet { publishVisibility() } }
  private var permissionWatch: Timer?
  private var hasScreenSession = false
  var archive: MovieArchive?
  var preferredScreen: NSScreen? { NSScreen.screens.first { $0.frame.contains(NSEvent.mouseLocation) } ?? NSScreen.main }
  var transientWindows = Set<CGWindowID>()
  var excluded: Set<CGWindowID> { transientWindows.union(pins.values.map(\.captureID) + editors.map(\.panel.captureID)) }

  override init() {
    super.init()
    let workspace = NSWorkspace.shared.notificationCenter
    for name in [NSWorkspace.sessionDidResignActiveNotification, NSWorkspace.willSleepNotification, NSWorkspace.screensDidSleepNotification] {
      workspace.addObserver(self, selector: #selector(stopForLock), name: name, object: nil)
    }
    DistributedNotificationCenter.default().addObserver(self, selector: #selector(stopForLock),
      name: NSNotification.Name("com.apple.screenIsLocked"), object: nil)
    NotificationCenter.default.addObserver(self, selector: #selector(displayChanged),
      name: NSApplication.didChangeScreenParametersNotification, object: nil)
    NotificationCenter.default.addObserver(self, selector: #selector(secureStop),
      name: NSApplication.willTerminateNotification, object: nil)
  }

  func select(owner: String) {
    let prefs = CaptureSettings(owner: owner)
    if let settings, settings.account != prefs.account { secureStop() }
    settings = prefs
    history = CaptureHistory(settings: prefs)
    archive = MovieArchive(account: prefs.account)
    refreshRecovery()
  }

  func reset() {
    secureStop()
    transientWindows.removeAll()
    settings = nil
    history = nil
    archive = nil
    recoveryChanged?(false)
  }

  @objc nonisolated private func stopForLock() {
    if Thread.isMainThread { MainActor.assumeIsolated { secureStop() } }
    else { DispatchQueue.main.async { [weak self] in self?.secureStop() } }
  }

  @objc private func secureStop() {
    generation &+= 1
    let old = activity
    activity = nil
    old?.interrupt(reason: "录制已停止，未保存内容保留在原账号。", privateSession: true)
    hideThumbnail()
    history?.clearSession()
    savePanel?.cancel(nil)
    savePanel = nil
    endEditing()
    dismissMessage()
    for pin in pins.values { pin.copyImage = nil; pin.close() }
    pins.removeAll()
  }

  @objc private func displayChanged() {
    let screens = NSScreen.screens.compactMap(CaptureDisplay.init)
    let sources = editors.map(\.display) + (activity.map { [$0.display] } ?? [])
    guard sources.contains(where: { source in
      !screens.contains { $0.id == source.id && $0.frame == source.frame && $0.pixels == source.pixels }
    }) else { return }
    if let activity { activity.interrupt(reason: "显示器或分辨率发生变化，采集已停止。", privateSession: false) }
    else {
      endEditing()
      offerRetry("显示器或分辨率发生变化，请重新框选。", for: .screenshot)
    }
  }

  private func watchPermission() {
    hasScreenSession = true
    permissionWatch?.invalidate()
    let timer = Timer(timeInterval: 1.5, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated {
        guard let self, self.hasScreenSession, !CGPreflightScreenCaptureAccess() else { return }
        self.endEditing()
        self.permission(.screenshot)
      }
    }
    RunLoop.main.add(timer, forMode: .common)
    permissionWatch = timer
  }

  func begin(_ command: CaptureShortcut) {
    guard settings != nil else { return }
    if command == .pins || command == .passthrough { managePins(command); return }
    guard !raiseIfActive() else { return }
    if let thumbnail { transientWindows.insert(thumbnail.captureID) }
    hideThumbnail()
    if command == .combine { chooseImages(for: nil, session: nil); return }
    if command == .history { showHistory(); return }
    if command == .recover { showRecovery(); return }
    guard #available(macOS 12.3, *) else {
      showMessage(title: "当前系统不支持屏幕取景", detail: "请使用 ⇧⌘4 截图，再在剪贴板历史中选择图片标注或提取文字。")
      return
    }
    guard CGPreflightScreenCaptureAccess() else { permission(command); return }
    if command == .timer {
      chooseDelay()
      return
    }
    freeze(command)
  }

  @available(macOS 12.3, *)
  private func freeze(_ command: CaptureShortcut) {
    generation &+= 1
    let ticket = generation
    screenTask = Task { [weak self] in
      do {
        // Let the transient launcher and status menu leave the window server first.
        try await Task.sleep(nanoseconds: 145_000_000)
        guard let self, self.generation == ticket else { return }
        let screens = NSScreen.screens.compactMap(CaptureDisplay.init)
        let excluded = self.excluded
        self.transientWindows.removeAll()
        let snapshots = try await ScreenSource.snapshot(displays: screens, excluding: excluded)
        guard self.generation == ticket, !Task.isCancelled else { return }
        self.screenTask = nil
        self.watchPermission()
        self.present(snapshots, live: true, intent: command)
      } catch {
        guard let self, self.generation == ticket, !Task.isCancelled else { return }
        self.screenTask = nil
        if !CGPreflightScreenCaptureAccess() { self.permission(command) }
        else { self.offerRetry((error as? CaptureFailure)?.message ?? "系统暂时无法读取屏幕。请等待窗口切换完成后重试。", for: command) }
      }
    }
  }

  func edit(_ data: Data, recognize: Bool) {
    guard settings != nil, !raiseIfActive(), let screen = preferredScreen, let display = CaptureDisplay(screen) else { return }
    hideThumbnail()
    generation &+= 1
    let ticket = generation
    screenTask = Task { [weak self] in
      let image = await Task.detached(priority: .userInitiated) { CaptureImage.decode(data) }.value
      guard let self, ticket == self.generation, !Task.isCancelled else { return }
      self.screenTask = nil
      guard let image else {
        self.showMessage(title: "无法打开图片", detail: "图片格式不受支持或尺寸过大，请换一张重试。")
        return
      }
      self.present([FrozenScreen(display: display, image: image, windows: [])], live: false, intent: recognize ? .text : .screenshot)
    }
  }

  func present(_ screens: [FrozenScreen], live: Bool, intent: CaptureShortcut) {
    guard let settings else { return }
    editors = screens.map { frozen in
      let editor = CaptureEditor(frozen: frozen, live: live, intent: intent, settings: settings)
      editor.delegate = self
      return editor
    }
    let first = editors.first { $0.display.frame.contains(NSEvent.mouseLocation) } ?? editors.first
    if let first { activate(first) }
  }

  func activate(_ editor: CaptureEditor) {
    guard editors.contains(where: { $0 === editor }), !editor.canvas.active else { return }
    if let other = editors.first(where: { $0.canvas.active }) {
      guard other.canvas.gesture == nil, other.doc.selection.isEmpty, other.annotation == nil,
            other.accessory == nil, !other.busy else { return }
      // The pending action follows the pointer across displays, never the crop or
      // annotations. This also handles choosing W or G after the session was opened.
      editor.intent = other.intent
      editor.canvas.windowMode = other.canvas.windowMode
      editor.canvas.format = editor.settings.format
      editor.doc.styles = editor.settings.styles
    }
    for current in editors where current !== editor { current.focus(false) }
    editor.focus(true)
  }

  func raiseIfActive() -> Bool {
    if let savePanel { savePanel.makeKeyAndOrderFront(nil) }
    else if let message { message.makeKeyAndOrderFront(nil) }
    else if let countdown { countdown.panel.orderFrontRegardless() }
    else if let activity { activity.raise() }
    else if let resumeRecordingSetup { resumeRecordingSetup() }
    else if let editor = editors.first(where: { $0.canvas.active }) {
      if !editor.busy { editor.panel.makeKeyAndOrderFront(nil) }
    }
    else { return screenTask != nil }
    return true
  }

  func endEditing() {
    generation &+= 1
    screenTask?.cancel()
    screenTask = nil
    countdown?.invalidate()
    countdown = nil
    hasScreenSession = false
    resumeRecordingSetup = nil
    permissionWatch?.invalidate()
    permissionWatch = nil
    for editor in editors { editor.close() }
    editors.removeAll()
    NSCursor.arrow.set()
  }

  func delay(_ seconds: Int) {
    endEditing()
    guard let screen = preferredScreen, [3, 5, 10].contains(seconds) else { return }
    let timer = CaptureCountdown(seconds: seconds)
    countdown = timer
    timer.show(screen: screen.visibleFrame, recording: false) { [weak self] success in
      self?.countdown = nil
      if success { self?.begin(.screenshot) }
    }
  }

  func pin(_ image: CGImage, at frame: CGRect) {
    endEditing()
    let pin = PinnedCapture(image: image, frame: frame)
    pins[pin.id] = pin
    pin.dismiss = { [weak self, weak pin] in
      guard let pin else { return }
      pin.close()
      self?.pins.removeValue(forKey: pin.id)
    }
    pin.copyImage = { [weak self] data in self?.writeCapture(data, type: .png) ?? false }
    pin.orderFrontRegardless()
  }

  func publishCapture(_ data: Data, type: NSPasteboard.PasteboardType) -> CapturePasteboardWrite? {
    guard settings != nil else { return nil }
    return write?(data, type)
  }
}
