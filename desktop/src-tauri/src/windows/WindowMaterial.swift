import AppKit

/// Share the same contrast fallback across the launcher and standalone title bars.
/// The desktop menu owns its own backdrop in the shell.
@available(macOS 12, *)
@MainActor
final class WindowMaterial: NSVisualEffectView {
  private let solid = NSView()
  private let tint = NSView()
  private let outlined: Bool

  init(_ material: NSVisualEffectView.Material, outlined: Bool = false) {
    self.outlined = outlined
    super.init(frame: .zero)
    self.material = material
    blendingMode = .behindWindow
    state = .active
    wantsLayer = true
    if outlined {
      // Behind-window blur is composited outside the view's layer. Clip the
      // material itself as well as the foreground and reuse the mask on resize.
      let radius: CGFloat = 20
      let size = NSSize(width: 2 * radius + 2, height: 2 * radius + 2)
      let mask = NSImage(size: size, flipped: false) { rect in
        NSColor.black.setFill()
        NSBezierPath(roundedRect: rect, xRadius: radius, yRadius: radius).fill()
        return true
      }
      mask.capInsets = NSEdgeInsets(top: radius, left: radius, bottom: radius, right: radius)
      mask.resizingMode = .stretch
      maskImage = mask
      layer?.cornerRadius = radius
      layer?.borderWidth = 1
      layer?.masksToBounds = true
    }
    solid.wantsLayer = true
    solid.frame = bounds
    solid.autoresizingMask = [.width, .height]
    addSubview(solid)
    tint.wantsLayer = true
    tint.frame = bounds
    tint.autoresizingMask = [.width, .height]
    addSubview(tint)
    NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(applyPreferences),
      name: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil)
    applyPreferences()
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func viewDidChangeEffectiveAppearance() {
    super.viewDidChangeEffectiveAppearance()
    applyPreferences()
  }

  @objc private func applyPreferences() {
    apply(reduceTransparency: NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency,
          increaseContrast: NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast)
  }

  func apply(reduceTransparency: Bool, increaseContrast: Bool) {
    solid.isHidden = !reduceTransparency
    tint.isHidden = reduceTransparency
    effectiveAppearance.performAsCurrentDrawingAppearance {
      solid.layer?.backgroundColor = NSColor.windowBackgroundColor.withAlphaComponent(1).cgColor
      // Keep white text legible over a bright wallpaper. Use the same cool
      // hue on light surfaces without tinting the application underneath.
      let dark = effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
      let wash = dark
        ? NSColor(srgbRed: 0.045, green: 0.112, blue: 0.16, alpha: outlined ? 0.50 : 0.30)
        : NSColor(srgbRed: 0.955, green: 0.99, blue: 0.987, alpha: outlined ? 0.32 : 0.48)
      tint.layer?.backgroundColor = wash.cgColor
      if outlined {
        layer?.borderColor = NSColor.labelColor.withAlphaComponent(increaseContrast ? 0.65 : 0.20).cgColor
      }
    }
  }
}
