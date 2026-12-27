import AppKit

/// AppKit coordinates, in points, including displays to the left or above the main display.
struct IslandGeometry: Equatable {
  let screen: CGRect
  let cutout: CGRect
  let display: CGDirectDisplayID

  init?(display: CGDirectDisplayID, builtin: Bool, mirrored: Bool, frame: CGRect,
        safeTop: CGFloat, left: CGRect?, right: CGRect?) {
    guard builtin, !mirrored, safeTop >= 18, safeTop < 90, frame.width >= 600,
      let left, let right, left.width > 0, right.width > 0, abs(left.maxY - frame.maxY) <= 1,
      abs(right.maxY - frame.maxY) <= 1, left.maxX > frame.minX, right.minX < frame.maxX,
      right.minX - left.maxX >= 52, right.minX - left.maxX < frame.width * 0.38 else { return nil }
    screen = frame
    self.display = display
    cutout = CGRect(x: left.maxX, y: frame.maxY - safeTop, width: right.minX - left.maxX, height: safeTop)
  }

  @available(macOS 12, *)
  @MainActor static func connected() -> Self? {
    for screen in NSScreen.screens {
      guard let number = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber else { continue }
      let id = number.uint32Value
      if let area = Self(display: id, builtin: CGDisplayIsBuiltin(id) != 0,
                         mirrored: CGDisplayIsInMirrorSet(id) != 0,
                         frame: screen.frame, safeTop: screen.safeAreaInsets.top,
                         left: screen.auxiliaryTopLeftArea, right: screen.auxiliaryTopRightArea) {
        return area
      }
    }
    return nil
  }

  func frame(_ size: CGSize) -> CGRect {
    let width = min(size.width, min(cutout.midX - screen.minX, screen.maxX - cutout.midX) * 2 - 20)
    let height = min(size.height, cutout.minY - screen.minY - 24)
    return CGRect(x: round(cutout.midX - width / 2), y: cutout.minY - height, width: width, height: height)
  }

  // Keep layout and drop coordinates below the camera. Only the visible
  // surface extends to the top of this display, including the menu bar.
  func panelFrame(_ page: IslandPage, layout dashboard: IslandLayout? = nil) -> CGRect {
    guard page != .rest else { return .zero }
    var size = page.size
    if page == .home, let dashboard {
      size = dashboard.size
      size.width += 2 * IslandPage.shoulder
    }
    let layout = frame(size)
    return CGRect(x: layout.minX, y: layout.minY, width: layout.width, height: screen.maxY - layout.minY)
  }

  func hotZone(wings: CGFloat = 0) -> CGRect {
    CGRect(x: cutout.minX - wings, y: cutout.minY - 1, width: cutout.width + 2 * wings, height: cutout.height + 1)
  }

  /// Only inspect public window bounds and levels. This never requests a screenshot, app titles or AX access.
  func hasFullScreenWindow(_ windows: [[String: Any]], displayBounds: CGRect) -> Bool {
    windows.contains { row in
      guard row[kCGWindowLayer as String] as? Int == 0,
        let raw = row[kCGWindowBounds as String] as? [String: Any],
        let frame = CGRect(dictionaryRepresentation: raw as CFDictionary),
        frame.width >= displayBounds.width - 1, frame.maxY >= displayBounds.maxY - 1,
        frame.minX <= displayBounds.minX + 1, frame.maxX >= displayBounds.maxX - 1 else { return false }
      // A full-screen Space can start immediately under the camera exclusion.
      // A maximized regular window still leaves the extra menu separator.
      return frame.minY <= displayBounds.minY + cutout.height
    }
  }

  @MainActor func quietSpace() -> Bool {
    let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    return hasFullScreenWindow(list, displayBounds: CGDisplayBounds(display))
  }
}

enum IslandPage: Equatable {
  case rest, glance, home, edit, drop, alert, detail(String)

  var isDetail: Bool { if case .detail = self { return true }; return false }

  // Reserve the two flared corners outside the interactive content.
  static let shoulder: CGFloat = 14
  var size: CGSize {
    let content = contentSize
    guard content != .zero else { return .zero }
    return CGSize(width: content.width + 2 * Self.shoulder, height: content.height)
  }

  private var contentSize: CGSize {
    switch self {
    case .rest: return .zero
    case .glance: return CGSize(width: 366, height: 48)
    case .home: return CGSize(width: 896, height: 340)
    case .edit: return CGSize(width: 1080, height: CGFloat.greatestFiniteMagnitude)
    case .drop: return CGSize(width: 568, height: 180)
    case .alert: return CGSize(width: 472, height: 82)
    case .detail(let key):
      switch key {
      case "native.translate", "native.workspace", "native.mirror", "native.developer": return CGSize(width: 612, height: 494)
      case "monitor": return CGSize(width: 606, height: 500)
      case "tray": return CGSize(width: 664, height: 335)
      case "clipboard": return CGSize(width: 664, height: 388)
      case "prompter", "camera": return CGSize(width: 576, height: 384)
      case "music": return CGSize(width: 528, height: 370)
      case "devices", "weather": return CGSize(width: 488, height: 316)
      case "compose": return CGSize(width: 490, height: 249)
      default: return CGSize(width: 502, height: 338)
      }
    }
  }

  var pinned: Bool {
    switch self { case .home, .edit, .detail: return true; default: return false }
  }
}

enum IslandTiming {
  static let peek: TimeInterval = 0.21
  static let open: TimeInterval = 0.27
  static let close: TimeInterval = 0.18
  static let reminder: TimeInterval = 4
  static func duration(from: IslandPage, to: IslandPage, reduced: Bool) -> TimeInterval {
    if reduced { return 0.08 }
    if to == .rest { return close }
    if to == .glance || to == .drop { return peek }
    return from == to ? 0 : open
  }
}
