import AppKit

/// The entire launcher is one material. Children draw just their labels, controls and selection.
@available(macOS 12, *)
@MainActor
enum LauncherSurface {
  static func install(in panel: NSPanel) -> NSView {
    #if compiler(>=6.2)
    if #available(macOS 26, *) {
      // NSPanel may add a square frame to a glass root view. Keep the window
      // transparent and let its single, inset glass subview define the outline.
      let root = NSView()
      root.wantsLayer = true
      root.layer?.cornerRadius = 25
      root.layer?.masksToBounds = true
      panel.contentView = root
      let glass = NSGlassEffectView()
      glass.translatesAutoresizingMaskIntoConstraints = false
      root.addSubview(glass)
      NSLayoutConstraint.activate([
        glass.leadingAnchor.constraint(equalTo: root.leadingAnchor, constant: 1),
        glass.trailingAnchor.constraint(equalTo: root.trailingAnchor, constant: -1),
        glass.topAnchor.constraint(equalTo: root.topAnchor, constant: 1),
        glass.bottomAnchor.constraint(equalTo: root.bottomAnchor, constant: -1),
      ])
      glass.cornerRadius = 24
      glass.style = .regular
      let content = LauncherGlassContent()
      content.wantsLayer = true
      content.layer?.cornerCurve = .continuous
      content.layer?.cornerRadius = glass.cornerRadius
      content.layer?.masksToBounds = true
      glass.contentView = content
      return content
    }
    #endif
    let material = WindowMaterial(.popover, outlined: true)
    panel.contentView = material
    return material
  }
}

/// One flat contrast wash above the system glass, with no extra blur or render pass.
private final class LauncherGlassContent: NSView {
  override func viewDidChangeEffectiveAppearance() {
    super.viewDidChangeEffectiveAppearance()
    let dark = effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
    layer?.backgroundColor = (dark
      ? NSColor(srgbRed: 0.025, green: 0.11, blue: 0.16, alpha: 0.38)
      : NSColor(srgbRed: 0.96, green: 0.99, blue: 0.99, alpha: 0.18)).cgColor
  }
}

struct LauncherPlacement {
  private var topLeft: NSPoint?
  private var screenFrame: NSRect?

  mutating func remember(_ window: NSRect, on screen: NSRect) {
    topLeft = NSPoint(x: window.minX, y: window.maxY)
    screenFrame = screen
  }

  func frame(for size: NSSize, on screen: NSRect) -> NSRect {
    let anchor = screen == screenFrame ? topLeft : nil
    let x = anchor?.x ?? screen.midX - size.width / 2
    let y = anchor.map { $0.y - size.height } ?? screen.midY - size.height / 2
    return NSRect(x: max(screen.minX, min(x, screen.maxX - size.width)),
                  y: max(screen.minY, min(y, screen.maxY - size.height)),
                  width: size.width, height: size.height)
  }
}
