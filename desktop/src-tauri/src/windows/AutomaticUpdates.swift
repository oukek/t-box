import AppKit
import WebKit

/// macOS owns the preference and wakeups. The trusted shell still performs the
/// existing application save checks and shares the manual updater's scheduler.
@available(macOS 12, *)
@MainActor
final class AutomaticUpdates: NSObject {
  static weak var current: AutomaticUpdates?
  private static let preference = "ark.system.automaticUpdates"
  private weak var shell: WKWebView?
  private let defaults: UserDefaults
  private var timer: Timer?
  private var inactiveSince: Date?
  var safeToRestart: () -> Bool = { false }
  private(set) var enabled: Bool

  init(shell: WKWebView, defaults: UserDefaults = .standard) {
    self.shell = shell
    self.defaults = defaults
    enabled = defaults.bool(forKey: Self.preference)
    super.init()
    Self.current = self
    NotificationCenter.default.addObserver(self, selector: #selector(activityChanged),
      name: NSApplication.didResignActiveNotification, object: nil)
    NotificationCenter.default.addObserver(self, selector: #selector(activityChanged),
      name: NSApplication.didBecomeActiveNotification, object: nil)
    NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(didWake),
      name: NSWorkspace.didWakeNotification, object: nil)
    activityChanged()
    schedule()
  }

  @objc private func activityChanged() { inactiveSince = NSApp.isActive ? nil : Date() }

  static func idle(visible: Bool, minimized: Bool, inactiveSince: Date?, now: Date = Date()) -> Bool {
    !visible || minimized || inactiveSince.map { now.timeIntervalSince($0) >= 300 } == true
  }

  var permitted: Bool {
    guard enabled, let window = shell?.window, window.attachedSheet == nil,
      Self.idle(visible: window.isVisible, minimized: window.isMiniaturized, inactiveSince: inactiveSince)
      else { return false }
    return safeToRestart()
  }

  func setEnabled(_ value: Bool) {
    enabled = value
    defaults.set(value, forKey: Self.preference)
    schedule()
  }

  private func schedule() {
    timer?.invalidate()
    timer = nil
    guard enabled else { return }
    let wake = Timer(timeInterval: 60, repeats: true) { [weak self] timer in
      MainActor.assumeIsolated {
        guard let self else { timer.invalidate(); return }
        self.tick()
      }
    }
    wake.tolerance = 5
    RunLoop.main.add(wake, forMode: .common)
    timer = wake
  }

  @objc nonisolated private func didWake() {
    DispatchQueue.main.async { [weak self] in self?.tick() }
  }

  private func tick() {
    guard enabled else { return }
    shell?.evaluateJavaScript("window.dispatchEvent(new Event('ark:update-tick'))")
  }
}

@_cdecl("ark_allow_automatic_update")
@MainActor public func arkAllowAutomaticUpdate() -> Bool {
  if #available(macOS 12, *) { return AutomaticUpdates.current?.permitted == true }
  return false
}
