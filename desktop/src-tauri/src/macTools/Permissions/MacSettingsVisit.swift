import AppKit
import SwiftUI

/// The Settings process often survives closing its last window. Watch the
/// window, not only the PID. Never bring Ark forward over a deliberate switch.
struct MacSettingsTransition {
  enum Front { case settings, ark, other }
  enum Action { case wait, guide, hide, pause, restore, discard }
  private var sawSettings = false
  private var sawWindow = false
  private var awaySince: TimeInterval?
  private var missingSince: TimeInterval?
  // The previous app can become frontmost while the closing animation of
  // System Settings is still on screen. Keep sampling through that interval.
  private static let switchGrace: TimeInterval = 1.2

  mutating func next(front: Front, visible: Bool?, elapsed: TimeInterval) -> Action {
    if front == .settings {
      sawSettings = true
      if visible == true {
        sawWindow = true
        awaySince = nil
      }
    }
    guard sawSettings else {
      if elapsed < 5 { return .wait }
      return front == .ark ? .guide : .discard
    }
    if front == .ark { return .restore }
    if visible == false, sawWindow || front != .settings {
      if missingSince == nil { missingSince = elapsed }
      guard elapsed - (missingSince ?? elapsed) >= 0.28 else { return .wait }
      if let awaySince, let missingSince, missingSince - awaySince >= Self.switchGrace { return .discard }
      return .restore
    }
    missingSince = nil
    if front != .settings {
      if visible == nil { return .discard }
      if awaySince == nil { awaySince = elapsed }
      let away = elapsed - (awaySince ?? elapsed)
      if away >= 90 { return .discard }
      return away >= Self.switchGrace ? .pause : .hide
    }
    if visible == false && elapsed >= 5 { return .restore }
    return visible == true || visible == nil && elapsed >= 1 ? .guide : .wait
  }
}

@available(macOS 12, *)
@MainActor
final class MacSettingsVisit: NSObject {
  private let pane: MacSettings.Pane
  private weak var source: NSWindow?
  private let reviewing: Bool
  private let active: Bool
  private var onReturn: (() -> Void)?
  private var panel: NSPanel?
  private var timer: Timer?
  private var started: TimeInterval = 0
  private var transition = MacSettingsTransition()
  private var ended = false
  private var userMoved = false
  private var lastFrame: CGRect?
  static let settingsID = "com.apple.systempreferences"

  init(pane: MacSettings.Pane, source: NSWindow?, reviewing: Bool = false, active: Bool = false, onReturn: (() -> Void)? = nil) {
    self.pane = pane
    self.source = source?.sheetParent ?? source
    self.reviewing = reviewing
    self.active = active
    self.onReturn = onReturn
  }

  @discardableResult
  func begin() -> Bool {
    if let source {
      for name in [NSWindow.willCloseNotification, NSWindow.willMiniaturizeNotification] {
        NotificationCenter.default.addObserver(self, selector: #selector(abandon), name: name, object: source)
      }
    }
    let events = NSWorkspace.shared.notificationCenter
    for name in [NSWorkspace.willSleepNotification, NSWorkspace.sessionDidResignActiveNotification] {
      events.addObserver(self, selector: #selector(abandon), name: name, object: nil)
    }
    events.addObserver(self, selector: #selector(activated), name: NSWorkspace.didActivateApplicationNotification, object: nil)
    started = ProcessInfo.processInfo.systemUptime
    let opened = pane.launch()
    if !opened { show(near: nil) }
    let watch = Timer(timeInterval: 0.32, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated { self?.observe() }
    }
    watch.tolerance = 0.08
    timer = watch
    RunLoop.main.add(watch, forMode: .common)
    return opened
  }

  @objc private func activated() {
    // Resume only on app changes while the user is working elsewhere.
    timer?.fireDate = Date().addingTimeInterval(0.08)
  }

  @objc nonisolated private func abandon() {
    if Thread.isMainThread { MainActor.assumeIsolated { finish(restore: false) } }
    else { DispatchQueue.main.async { [weak self] in self?.finish(restore: false) } }
  }

  func finish(restore: Bool, keepKeyWindow: Bool = false) {
    guard !ended else { return }
    ended = true
    timer?.invalidate()
    timer = nil
    NotificationCenter.default.removeObserver(self)
    NSWorkspace.shared.notificationCenter.removeObserver(self)
    panel?.orderOut(nil)
    panel?.contentView = nil
    panel = nil
    let callback = onReturn
    onReturn = nil
    MacSettings.ended(self)
    guard restore else { return }
    if let source, !source.isMiniaturized, !keepKeyWindow {
      NSApp.unhide(nil)
      NSApp.activate(ignoringOtherApps: true)
      source.makeKeyAndOrderFront(nil)
      source.attachedSheet?.makeKeyAndOrderFront(nil)
    }
    callback?()
  }

  private func observe() {
    guard !ended else { return }
    let foreground = NSWorkspace.shared.frontmostApplication
    let front: MacSettingsTransition.Front = foreground?.bundleIdentifier == Self.settingsID ? .settings :
      foreground?.processIdentifier == getpid() ? .ark : .other
    let elapsed = ProcessInfo.processInfo.systemUptime - started
    let settings = NSRunningApplication.runningApplications(withBundleIdentifier: Self.settingsID).first
    var frame: CGRect?
    var visible: Bool? = false
    if let settings {
      if let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] {
        frame = Self.settingsFrame(rows, pid: settings.processIdentifier, top: NSScreen.screens.first?.frame.maxY ?? 0)
        visible = frame != nil
      } else { visible = nil }
    }
    let action = transition.next(front: front, visible: visible, elapsed: elapsed)
    switch action {
    case .wait: break
    case .guide:
      // Keep watching for a return to the originating window, even when
      // the user is managing an enabled permission and needs no onboarding.
      if !active || panel != nil { show(near: frame) }
    case .hide: panel?.orderOut(nil)
    case .pause:
      panel?.orderOut(nil)
      timer?.fireDate = Date().addingTimeInterval(90)
    case .restore:
      let choseAnother = visible == true && front == .ark && NSApp.keyWindow?.isVisible == true && NSApp.keyWindow !== source &&
        NSApp.keyWindow?.sheetParent !== source && source?.isVisible == true
      finish(restore: true, keepKeyWindow: choseAnother)
    case .discard: finish(restore: false)
    }
  }

  /// Only geometry for the Settings PID is used. No pixels, window titles,
  /// accessibility privileges or screen recording permissions are needed.
  static func settingsFrame(_ rows: [[String: Any]], pid: pid_t, top: CGFloat) -> CGRect? {
    var largest: CGRect?
    for row in rows {
      guard row[kCGWindowOwnerPID as String] as? pid_t == pid,
        row[kCGWindowLayer as String] as? Int == 0,
        (row[kCGWindowAlpha as String] as? CGFloat ?? 1) > 0.05,
        let data = row[kCGWindowBounds as String] as? [String: CGFloat],
        let rect = CGRect(dictionaryRepresentation: data as CFDictionary),
        rect.width >= 350, rect.height >= 240 else { continue }
      if let largest, largest.width * largest.height >= rect.width * rect.height { continue }
      largest = CGRect(x: rect.minX, y: top - rect.maxY, width: rect.width, height: rect.height)
    }
    return largest
  }

  static func position(_ size: CGSize, beside target: CGRect?, in visible: CGRect) -> CGRect {
    let area = visible.insetBy(dx: 12, dy: 12)
    let width = min(size.width, area.width), height = min(size.height, area.height)
    let anchor = target ?? area
    let right = anchor.maxX + 12
    // On narrow displays overlap only the leading navigation column. Leave
    // the switches and the bottom + button in the content column reachable.
    let x = right + width <= area.maxX ? right : max(area.minX, anchor.minX - width - 12)
    let y = min(area.maxY - height, max(area.minY, anchor.maxY - height - 48))
    return CGRect(x: min(x, area.maxX - width), y: y, width: width, height: height).integral
  }

  private func show(near target: CGRect?) {
    let screen = target.flatMap { rect in
      NSScreen.screens.max { a, b in
        let first = a.frame.intersection(rect), second = b.frame.intersection(rect)
        return first.width * first.height < second.width * second.height
      }
    } ?? source?.screen ?? NSScreen.main
    guard let screen else { return }
    if panel == nil {
      let window = NSPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
      window.title = pane.guideTitle
      window.isOpaque = false
      window.backgroundColor = .clear
      window.isReleasedWhenClosed = false
      window.hidesOnDeactivate = false
      window.becomesKeyOnlyIfNeeded = true
      window.level = .floating
      window.hasShadow = true
      window.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary, .transient, .ignoresCycle]
      let app = Bundle.main.bundleURL
      let guide = MacPermissionGuide(pane: pane, reviewing: reviewing, app: app.pathExtension == "app" ? app : nil,
        moved: { [weak self] in self?.userMoved = true },
        reopen: { [weak self] in
          guard let self else { return }
          self.userMoved = false
          self.lastFrame = nil
          self.transition = MacSettingsTransition()
          self.started = ProcessInfo.processInfo.systemUptime
          _ = self.pane.launch()
        }, done: { [weak self] in self?.finish(restore: true) })
      let content = NSHostingView(rootView: guide)
      window.contentView = content
      window.setContentSize(content.fittingSize)
      panel = window
    }
    guard let panel else { return }
    let handle = CGRect(x: panel.frame.midX - 28, y: panel.frame.maxY - 36, width: 56, height: 20)
    let reachable = NSScreen.screens.contains { $0.visibleFrame.contains(handle) }
    if !reachable || (!userMoved && (lastFrame != target || !panel.isVisible)) {
      panel.setFrame(Self.position(panel.frame.size, beside: target, in: screen.visibleFrame), display: true)
      lastFrame = target
    }
    if !panel.isVisible { panel.orderFrontRegardless() }
  }
}
