import AppKit
import SwiftUI

@available(macOS 12, *)
@MainActor
final class IslandController: NSObject {
  enum Barrier: Hashable { case capture, locked, sleeping, inactive, screenSleep, popover, launcher, menu, changingSpace }
  let model: IslandModel
  private(set) var geometry: IslandGeometry?
  private var barriers = Set<Barrier>()
  private var surfaces: IslandSurfaces?
  private var monitors: [Any] = []
  private var hover: DispatchWorkItem?
  private var leave: DispatchWorkItem?
  private var alert: DispatchWorkItem?
  private var checkSpace: DispatchWorkItem?
  private var click: DispatchWorkItem?
  private var lastScroll: TimeInterval = 0
  private var held = false
  private var fullScreen = false
  private var recentering = false
  private var readingGeometry: @MainActor () -> IslandGeometry?
  private let spaceCheck: @MainActor (IslandGeometry) -> Bool
  var pointerLocation: () -> NSPoint = { NSEvent.mouseLocation }
  var commandsChanged: (() -> Void)?
  var beforeOpen: (() -> Void)?
  var supported: Bool { geometry != nil }
  var windowIDs: Set<CGWindowID> { surfaces?.ids ?? [] }
  var commands: [[String: Any]] {
    guard supported else { return [] }
    return [["id": "island", "title": "方舟灵动岛", "nativeMenu": true],
            ["id": "island:settings", "title": "自定灵动岛", "nativeMenu": true]]
  }

  init(monitor: MacPerformance, clipboard: ClipboardHistory,
       geometry: @escaping @MainActor () -> IslandGeometry? = { IslandGeometry.connected() },
       spaceCheck: @escaping @MainActor (IslandGeometry) -> Bool = { $0.quietSpace() }) {
    self.model = IslandModel(monitor: monitor, clipboard: clipboard)
    self.readingGeometry = geometry
    self.spaceCheck = spaceCheck
    super.init()
    self.geometry = geometry()
    model.changePage = { [weak self] from, to in self?.present(from: from, to: to) }
    model.changed = { [weak self] in self?.updateCap() }
    model.showAlert = { [weak self] item in self?.remind(item) == true }
    model.availabilityChanged = { [weak self] in self?.updateEnvironment() }
    model.hold = { [weak self] held in self?.held = held }
    observe()
  }

  func select(_ owner: String) {
    guard !owner.isEmpty else { reset(); return }
    model.extensions.frontmost = NSWorkspace.shared.frontmostApplication?.bundleIdentifier
    model.select(owner)
    updateEnvironment()
  }
  func reset() {
    cancelWaits()
    held = false
    barriers.subtract([.popover, .launcher, .capture, .menu])
    model.reset()
    disposeWindows()
  }

  func sync(_ raw: Any?) {
    model.configure(IslandProvider.decode(raw))
  }

  func suppress(_ barrier: Barrier, _ value: Bool) {
    guard value != barriers.contains(barrier) else { return }
    if value { barriers.insert(barrier) } else { barriers.remove(barrier) }
    updateEnvironment()
  }

  private func observe() {
    let center = NotificationCenter.default
    center.addObserver(self, selector: #selector(displayChanged), name: NSApplication.didChangeScreenParametersNotification, object: nil)
    center.addObserver(self, selector: #selector(environment(_:)), name: NSMenu.didBeginTrackingNotification, object: nil)
    center.addObserver(self, selector: #selector(environment(_:)), name: NSMenu.didEndTrackingNotification, object: nil)
    for name in [Notification.Name.NSProcessInfoPowerStateDidChange, ProcessInfo.thermalStateDidChangeNotification] {
      center.addObserver(self, selector: #selector(displayChanged), name: name, object: nil)
    }
    let workspace = NSWorkspace.shared.notificationCenter
    workspace.addObserver(self, selector: #selector(displayChanged), name: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil)
    for name in [NSWorkspace.willSleepNotification, NSWorkspace.didWakeNotification,
                 NSWorkspace.screensDidSleepNotification, NSWorkspace.screensDidWakeNotification,
                 NSWorkspace.sessionDidResignActiveNotification, NSWorkspace.sessionDidBecomeActiveNotification,
                 NSWorkspace.activeSpaceDidChangeNotification, NSWorkspace.didActivateApplicationNotification] {
      workspace.addObserver(self, selector: #selector(environment(_:)), name: name, object: nil)
    }
    for name in ["com.apple.screenIsLocked", "com.apple.screenIsUnlocked"] {
      DistributedNotificationCenter.default().addObserver(self, selector: #selector(environment(_:)), name: .init(name), object: nil)
    }
  }
  // Thermal, power, and workspace notifications can arrive off the main
  // thread. Menu tracking on main must still suppress the panel synchronously.
  @objc nonisolated private func displayChanged() {
    if Thread.isMainThread { MainActor.assumeIsolated { updateEnvironment() } }
    else { DispatchQueue.main.async { [weak self] in self?.updateEnvironment() } }
  }

  @objc nonisolated private func environment(_ notification: Notification) {
    let name = notification.name
    if Thread.isMainThread {
      MainActor.assumeIsolated {
        environmentChanged(name, app: notification.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication)
      }
    } else {
      DispatchQueue.main.async { [weak self] in
        self?.environmentChanged(name, app: name == NSWorkspace.didActivateApplicationNotification ? NSWorkspace.shared.frontmostApplication : nil)
      }
    }
  }

  private func environmentChanged(_ name: Notification.Name, app: NSRunningApplication?) {
    switch name {
    case .init("com.apple.screenIsLocked"): suppress(.locked, true)
    case .init("com.apple.screenIsUnlocked"): suppress(.locked, false)
    case NSWorkspace.willSleepNotification: suppress(.sleeping, true)
    case NSWorkspace.didWakeNotification: suppress(.sleeping, false)
    case NSWorkspace.screensDidSleepNotification: suppress(.screenSleep, true)
    case NSWorkspace.screensDidWakeNotification: suppress(.screenSleep, false)
    case NSWorkspace.sessionDidResignActiveNotification: suppress(.inactive, true)
    case NSWorkspace.sessionDidBecomeActiveNotification: suppress(.inactive, false)
    case NSMenu.didBeginTrackingNotification:
      if !held && !model.page.pinned { suppress(.menu, true) }
    case NSMenu.didEndTrackingNotification: suppress(.menu, false)
    case NSWorkspace.activeSpaceDidChangeNotification, NSWorkspace.didActivateApplicationNotification:
      if let app, app.processIdentifier != ProcessInfo.processInfo.processIdentifier {
        model.extensions.frontmost = app.bundleIdentifier
        if model.page == .home || model.page == .edit || model.page.pinned { model.refreshOverview(); model.objectWillChange.send() }
      }
      if name == NSWorkspace.activeSpaceDidChangeNotification { suppress(.changingSpace, true) }
      checkSpace?.cancel()
      let job = DispatchWorkItem { [weak self] in
        guard let self else { return }
        self.barriers.remove(.changingSpace)
        self.updateEnvironment()
      }
      checkSpace = job
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.27, execute: job)
    default: break
    }
  }

  func updateEnvironment() {
    guard !recentering else { return }
    recentering = true
    defer { recentering = false }
    let old = geometry
    let next = readingGeometry()
    geometry = next
    if (old == nil) != (next == nil) { commandsChanged?() }
    if old != next {
      model.setAvailable(false)
      disposeWindows()
    }
    fullScreen = next.map { model.preferences.hideFullScreen && barriers.isEmpty && spaceCheck($0) } ?? false
    guard let next, !model.owner.isEmpty, barriers.isEmpty, !fullScreen else {
      cancelWaits()
      let transient = next != nil && !fullScreen && !barriers.isEmpty && barriers.isSubset(of: [.launcher, .popover, .menu])
      model.setAvailable(false, keepingActivities: transient)
      disposeWindows()
      return
    }
    model.maximumHeight = next.cutout.minY - next.screen.minY - 24
    model.setAvailable(true)
    if !model.preferences.enabled && model.page != .edit { disposeWindows(); return }
    if surfaces == nil {
      let windows = IslandSurfaces(geometry: next, model: model)
      surfaces = windows
      wire(windows)
      installMonitors()
    } else { surfaces?.menuGeometryChanged() }
    updateCap()
  }

  func toggle(settings: Bool = false) {
    beforeOpen?()
    updateEnvironment()
    guard model.available else { return }
    if settings || !model.preferences.enabled {
      if model.page == .edit { model.back(); return }
      model.move(.edit)
    } else if model.page.pinned {
      model.move(.rest)
    } else { model.move(.home) }
  }

  func close() {
    cancelWaits()
    model.move(.rest)
  }

  private func disposeWindows() {
    cancelWaits()
    for token in monitors { NSEvent.removeMonitor(token) }
    monitors = []
    model.files.anchor = nil
    surfaces?.hide()
    surfaces = nil
  }
  private func cancelWaits() {
    click?.cancel(); click = nil
    hover?.cancel(); hover = nil
    leave?.cancel(); leave = nil
    alert?.cancel(); alert = nil
  }
  private func updateCap() {
    guard model.available, model.usable || model.page == .edit else { return }
    surfaces?.renderCap()
  }
  private func present(from: IslandPage, to: IslandPage) {
    cancelWaits()
    if to == .edit && surfaces == nil { updateEnvironment() }
    guard model.available, barriers.isEmpty, model.preferences.enabled || to == .edit else {
      disposeWindows(); return
    }
    surfaces?.present(from: from, to: to)
    updateCap()
  }

  private func wire(_ windows: IslandSurfaces) {
    model.files.anchor = windows.content
    model.extensions.window = windows.body
    windows.body.escape = { [weak self] in self?.model.back() }
    windows.body.specialKey = { [weak self] event in
      guard let self else { return false }
      if self.model.page == .detail("clipboard") {
        switch event.keyCode {
        case 125: self.model.clipboard.move(1)
        case 126: self.model.clipboard.move(-1)
        case 36, 76: self.model.clipboard.copy()
        default: return false
        }
        return true
      }
      if self.model.page == .detail("tray"), event.modifierFlags.contains(.command), event.charactersIgnoringModifiers == "v" {
        self.model.files.paste()
        return true
      }
      return false
    }
    for window in [windows.cap, windows.body, windows.bubble] {
      window.pressed = { [weak self, weak window] event in
        guard let self, let window, !self.held else { return false }
        let onCrown = window === self.surfaces?.cap ||
          (window === self.surfaces?.body && event.locationInWindow.y >= window.frame.height - (self.geometry?.cutout.height ?? 0))
        if onCrown && event.type == .scrollWheel {
          guard event.momentumPhase.isEmpty, event.timestamp - self.lastScroll > 0.18 else { return true }
          let horizontal = abs(event.scrollingDeltaX) > abs(event.scrollingDeltaY)
          let shift = event.modifierFlags.contains(.shift)
          let direction = horizontal ? (event.scrollingDeltaX > 0 ? "left" : "right") :
            (event.scrollingDeltaY > 0 ? (shift ? "shiftUp" : "up") : (shift ? "shiftDown" : "down"))
          if self.model.gesture(direction) { self.lastScroll = event.timestamp; return true }
        }
        if onCrown && event.type == .leftMouseDown && self.model.preferences.scenes?.gestures["double"] != nil {
          self.click?.cancel()
          if event.clickCount == 2 && self.model.gesture("double") { return true }
          let work = DispatchWorkItem { [weak self] in self?.toggle() }
          self.click = work
          DispatchQueue.main.asyncAfter(deadline:.now() + NSEvent.doubleClickInterval,execute:work)
          return true
        }
        if event.type == .rightMouseDown && (!self.model.page.pinned || onCrown || self.model.page == .home) {
          self.model.move(.edit)
          return true
        }
        guard event.type == .leftMouseDown else { return false }
        if window === self.surfaces?.bubble {
          switch self.surfaces?.badge {
          case .alert(let item): self.model.handle(item, primary: false)
          case .meeting: self.model.activate("today")
          case .focus: self.model.activate("focus")
          case nil: break
          }
          return true
        }
        if onCrown {
          self.toggle()
          return true
        }
        if self.model.page == .glance { self.model.move(.home); return true }
        return false
      }
    }
    for area in [windows.crown, windows.content, windows.dot] {
      area.pointer = { [weak self] inside in self?.pointer(inside) }
      area.dragging = { [weak self] location, entering in self?.drag(location, entering: entering) }
      area.exited = { [weak self] in self?.dragExit() }
      area.textMode = { [weak self] value in
        if self?.model.textDrag != value { self?.model.textDrag = value }
      }
      area.textDropped = { [weak self] value, target in
        self?.leave?.cancel()
        self?.model.receiveText(value, target: target)
      }
      area.dropped = { [weak self] files, target in
        self?.leave?.cancel()
        self?.model.drop(files, at: target)
      }
    }
  }

  func pointer(_ inside: Bool) {
    guard !held, model.usable, !model.pinned else { return }
    hover?.cancel(); hover = nil
    leave?.cancel(); leave = nil
    if inside {
      guard model.preferences.hover, model.page == .rest, NSEvent.pressedMouseButtons == 0 else { return }
      let task = DispatchWorkItem { [weak self] in
        self?.hover = nil
        guard let self, self.model.page == .rest, self.model.usable, NSEvent.pressedMouseButtons == 0,
          self.surfaces?.contains(self.pointerLocation()) == true else { return }
        self.model.move(.glance)
      }
      hover = task
      DispatchQueue.main.asyncAfter(deadline: .now() + Double(model.preferences.hoverDelay) / 1000, execute: task)
    } else if model.page == .glance {
      let task = DispatchWorkItem { [weak self] in
        self?.leave = nil
        guard let self, self.model.page == .glance, self.surfaces?.contains(self.pointerLocation()) == false else { return }
        self.model.move(.rest)
      }
      leave = task
      DispatchQueue.main.asyncAfter(deadline: .now() + Double(model.preferences.leaveDelay) / 1000, execute: task)
    }
  }
  private func remind(_ item: IslandAlert) -> Bool {
    guard !held, model.usable, model.preferences.activities, !model.pinned, model.page != .alert else { return false }
    model.tappedAlert = item
    model.move(.alert)
    let job = DispatchWorkItem { [weak self] in
      guard let self, self.model.page == .alert else { return }
      self.model.move(.rest)
    }
    alert = job
    DispatchQueue.main.asyncAfter(deadline: .now() + IslandTiming.reminder, execute: job)
    return true
  }
}

@available(macOS 12, *)
extension IslandController {
  private func installMonitors() {
    guard monitors.isEmpty else { return }
    let taps: NSEvent.EventTypeMask = [.leftMouseDown, .rightMouseDown, .otherMouseDown]
    var previousDrag = NSPasteboard(name: .drag).changeCount
    let observe: (NSEvent) -> Void = { [weak self] event in
      guard let self, !self.held, let screens = self.surfaces else { return }
      let mouse = self.pointerLocation()
      switch event.type {
      case .mouseMoved:
        // AppKit may skip mouseEntered at the camera or on the last screen pixel.
        guard self.model.page == .rest || self.model.page == .glance else { return }
        let inside = screens.contains(mouse)
        if inside && self.model.page == .rest && self.hover == nil { self.pointer(true) }
        if !inside && (self.hover != nil || (self.model.page == .glance && self.leave == nil)) { self.pointer(false) }
        if inside && self.leave != nil { self.pointer(true) }
      case .leftMouseDragged:
        if self.model.page == .drop {
          if !screens.contains(mouse, margin: 12) { self.dragExit() }
          return
        }
        guard self.model.usable, self.geometry?.cutout.insetBy(dx: -24, dy: -18).contains(mouse) == true else { return }
        let board = NSPasteboard(name: .drag)
        guard board.changeCount != previousDrag, let kind = board.availableType(from: [.fileURL,.URL,.string]) else { return }
        self.model.textDrag = kind != .fileURL
        _ = self.drag(mouse, entering: true)
      case .leftMouseUp:
        if self.model.page == .drop { self.dragExit() }
      default:
        previousDrag = NSPasteboard(name: .drag).changeCount
        if self.model.page != .rest && !screens.contains(mouse) && screens.body.attachedSheet == nil {
          self.close()
        }
      }
    }
    let events = taps.union([.leftMouseDragged, .leftMouseUp, .mouseMoved])
    if let token = NSEvent.addGlobalMonitorForEvents(matching: events, handler: observe) { monitors.append(token) }
    if let token = NSEvent.addLocalMonitorForEvents(matching: events, handler: { event in observe(event); return event }) {
      monitors.append(token)
    }
  }

  func drag(_ point: NSPoint, entering: Bool) -> IslandDrop? {
    guard model.usable, !held, let geometry, let surfaces else { return nil }
    if model.page != .drop {
      guard entering, geometry.cutout.insetBy(dx: -42, dy: -25).contains(point) else { return nil }
      model.move(.drop)
    }
    if surfaces.contains(point, margin: 20) { leave?.cancel(); leave = nil }
    let frame = geometry.frame(IslandPage.drop.size)
    let target = IslandSurfaces.dropTarget(at: point, in: frame)
    if model.target != target { model.target = target }
    if !surfaces.contains(point, margin: 20) { dragExit() }
    return target
  }

  func dragExit() {
    guard model.page == .drop, leave == nil else { return }
    let job = DispatchWorkItem { [weak self] in self?.model.cancelDrag() }
    leave = job
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.13, execute: job)
  }
}
