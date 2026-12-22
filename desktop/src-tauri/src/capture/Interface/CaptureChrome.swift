import AppKit
import SwiftUI

@available(macOS 12, *)
struct CaptureDragArea: NSViewRepresentable {
  func makeNSView(context: Context) -> PanelDragArea { PanelDragArea() }
  func updateNSView(_ view: PanelDragArea, context: Context) {}
}

@available(macOS 12, *)
@MainActor
class CapturePanel: NSPanel {
  var allowsKey = true
  override var canBecomeKey: Bool { allowsKey }
  override var canBecomeMain: Bool { false }
  var onKey: ((NSEvent) -> Bool)?
  var dismiss: (() -> Void)?
  private(set) var primaryPress = 0
  private(set) var handlingPrimaryButton = false

  override func sendEvent(_ event: NSEvent) {
    // A toolbar can be created inside mouseDown (window pick) or mouseUp
    // (crop). Its buttons must never inherit that same pointer sequence.
    let previous = handlingPrimaryButton
    handlingPrimaryButton = event.type == .leftMouseDown || event.type == .leftMouseUp
    if event.type == .leftMouseDown { primaryPress &+= 1 }
    defer { handlingPrimaryButton = previous }
    super.sendEvent(event)
  }

  init(frame: NSRect, interactive: Bool = true, level: NSWindow.Level = .screenSaver) {
    super.init(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    isReleasedWhenClosed = false
    hasShadow = false
    backgroundColor = .clear
    isOpaque = false
    hidesOnDeactivate = false
    isFloatingPanel = true
    animationBehavior = .none
    collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
    self.level = level
    acceptsMouseMovedEvents = true
    ignoresMouseEvents = !interactive
    allowsKey = interactive
    appearance = NSAppearance(named: .darkAqua)
  }

  var captureID: CGWindowID { CGWindowID(max(0, windowNumber)) }

  func host<V: View>(_ view: V, centeredOn point: CGPoint, in visible: CGRect, draggable: Bool = true) {
    let host = NSHostingView(rootView: view.environment(\.colorScheme, .dark))
    let size = host.fittingSize
    let target = CGRect(x: point.x - size.width / 2, y: point.y - size.height / 2,
                        width: ceil(size.width), height: ceil(size.height)).placed(in: visible.insetBy(dx: 6, dy: 6))
    setFrame(target, display: false)
    host.frame = CGRect(origin: .zero, size: target.size)
    contentView = host
    isMovableByWindowBackground = draggable
    hasShadow = true
  }

  override func performClose(_ sender: Any?) { dismiss?() }
  override func cancelOperation(_ sender: Any?) { dismiss?() }

  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    let modifiers = event.modifierFlags.intersection([.command, .shift, .option, .control])
    let key = event.charactersIgnoringModifiers?.lowercased()
    if modifiers == .command, key == "q" || key == "w" {
      if !event.isARepeat { dismiss?() }
      return true
    }
    if let editor = firstResponder as? NSTextView {
      if editor.hasMarkedText() { return super.performKeyEquivalent(with: event) }
      if editor.performKeyEquivalent(with: event) { return true }
    }
    if modifiers.contains(.command), onKey?(event) == true { return true }
    return super.performKeyEquivalent(with: event)
  }

  override func keyDown(with event: NSEvent) {
    if onKey?(event) != true { super.keyDown(with: event) }
  }
}

@available(macOS 12, *)
enum CaptureTheme {
  static let mint = Color(red: 0.52, green: 0.91, blue: 0.82)
  static let coral = Color(red: 1, green: 0.43, blue: 0.38)
  static let ink = Color(red: 0.075, green: 0.135, blue: 0.18)
  static let surface = Color(red: 0.105, green: 0.17, blue: 0.23)
  static let subtle = Color.white.opacity(0.68)
  static let teal = NSColor(srgbRed: 0.13, green: 0.75, blue: 0.67, alpha: 1)
}

@available(macOS 12, *)
struct CaptureCard<Content: View>: View {
  @Environment(\.accessibilityReduceTransparency) private var solid
  let padding: CGFloat
  let content: Content
  init(padding: CGFloat = 16, @ViewBuilder _ build: () -> Content) {
    self.padding = padding
    content = build()
  }

  var body: some View {
    let shape = RoundedRectangle(cornerRadius: 16, style: .continuous)
    content
      .foregroundColor(.white).font(.system(size: 13, weight: .medium))
      .padding(padding)
      .background(LinearGradient(colors: [CaptureTheme.surface.opacity(solid ? 1 : 0.975), CaptureTheme.ink.opacity(solid ? 1 : 0.975)],
                                 startPoint: .topLeading, endPoint: .bottomTrailing))
      .clipShape(shape)
      .overlay(shape.strokeBorder(Color.white.opacity(0.18), lineWidth: 1).allowsHitTesting(false))
      .environment(\.colorScheme, .dark)
  }
}

@available(macOS 12, *)
struct CaptureButtonStyle: ButtonStyle {
  var accent: Color? = nil
  var selected = false
  var compact = false
  @Environment(\.isEnabled) private var enabled
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(.system(size: compact ? 12 : 13, weight: .medium))
      .padding(.horizontal, compact ? 8 : 12)
      .frame(height: compact ? 28 : 34)
      .foregroundColor(accent != nil ? CaptureTheme.ink : selected ? CaptureTheme.mint : .white)
      .background(accent ?? (selected ? CaptureTheme.mint.opacity(0.18) : Color.white.opacity(0.075)))
      .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
      .opacity(enabled ? (configuration.isPressed ? 0.7 : 1) : 0.38)
      .contentShape(Rectangle())
  }
}

@available(macOS 12, *)
struct CaptureIcon: View {
  let title: String
  let symbol: String
  var on = false
  var tint = Color.white
  var size: CGFloat = 32
  let run: () -> Void
  @State private var hover = false
  @Environment(\.isEnabled) private var enabled
  var body: some View {
    Button(action: run) {
      Image(systemName: symbol).font(.system(size: 15, weight: .medium))
        .foregroundColor(on ? CaptureTheme.mint : tint)
        .frame(width: size, height: size)
        .background(on ? CaptureTheme.mint.opacity(0.16) : Color.white.opacity(hover && enabled ? 0.115 : 0))
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        .contentShape(Rectangle())
    }.buttonStyle(.plain).opacity(enabled ? 1 : 0.3)
      .onHover { hover = $0 }.help(title).accessibilityLabel(title)
  }
}

@available(macOS 12, *)
struct CaptureChoices<Value: Hashable>: View {
  let options: [Value]
  let current: Value
  let title: (Value) -> String
  let choose: (Value) -> Void
  var body: some View {
    HStack(spacing: 2) {
      ForEach(options, id: \.self) { option in
        Button { choose(option) } label: {
          Text(title(option)).font(.system(size: 12, weight: .medium)).lineLimit(1)
            .frame(maxWidth: .infinity).frame(height: 28)
            .foregroundColor(current == option ? CaptureTheme.mint : .white.opacity(0.82))
            .background(current == option ? CaptureTheme.mint.opacity(0.2) : .clear)
            .cornerRadius(7).contentShape(Rectangle())
        }.buttonStyle(.plain)
      }
    }.padding(3).background(Color.black.opacity(0.19)).cornerRadius(9)
  }
}

@available(macOS 12, *)
struct CaptureMessage: View {
  struct Action {
    let title: String
    let accent: Color?
    let run: () -> Void
    init(_ title: String, _ accent: Color? = nil, run: @escaping () -> Void) {
      self.title = title
      self.accent = accent
      self.run = run
    }
  }
  let title: String
  let detail: String
  var icon = "viewfinder"
  let actions: [Action]
  var body: some View {
    CaptureCard(padding: 20) {
      VStack(alignment: .leading, spacing: 14) {
        Label(title, systemImage: icon).font(.system(size: 16, weight: .semibold))
        Text(detail).font(.system(size: 13)).lineSpacing(4).foregroundColor(CaptureTheme.subtle)
          .fixedSize(horizontal: false, vertical: true)
        HStack {
          Spacer()
          ForEach(actions.indices, id: \.self) { index in
            Button(actions[index].title, action: actions[index].run)
              .buttonStyle(CaptureButtonStyle(accent: actions[index].accent))
          }
        }.padding(.top, 3)
      }.frame(width: 364)
    }
  }
}
