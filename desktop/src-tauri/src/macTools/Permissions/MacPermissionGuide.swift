import SwiftUI

@available(macOS 12, *)
struct MacPermissionGuide: View {
  let pane: MacSettings.Pane
  let reviewing: Bool
  let app: URL?
  let moved: () -> Void
  let reopen: () -> Void
  let done: () -> Void

  private let major = ProcessInfo.processInfo.operatingSystemVersion.majorVersion
  private var name: String { app?.deletingPathExtension().lastPathComponent ?? "T方舟" }
  var body: some View {
    VStack(alignment: .leading, spacing: 13) {
      HStack(spacing: 8) {
        Image(systemName: pane.symbol).font(.system(size: 15, weight: .medium))
          .foregroundColor(LauncherStyle.accent)
        Text(pane.guideTitle).font(.system(size: 12, weight: .medium)).foregroundStyle(.secondary)
        Spacer()
        Image(systemName: "arrow.up.and.down.and.arrow.left.and.right").font(.caption).foregroundStyle(.secondary)
      }.frame(height: 20).overlay(GuideHandle(moved: moved)).help("拖动引导窗口")
      Text(pane.location(major: major))
        .font(.system(size: 15, weight: .semibold)).fixedSize(horizontal: false, vertical: true)
      if let directions = pane.directions(major: major) {
        Text(verbatim: directions).font(.callout).fixedSize(horizontal: false, vertical: true)
      }
      if pane.acceptsApp, !reviewing, let app {
        HStack(spacing: 10) {
          GuideAppIcon(app: app).frame(width: 50, height: 50)
          VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: name).fontWeight(.medium).lineLimit(1).truncationMode(.middle)
            Text("拖动图标到权限列表").font(.callout).foregroundColor(LauncherStyle.accent)
          }
          Spacer(minLength: 0)
          Image(systemName: "hand.draw").foregroundColor(LauncherStyle.accent)
        }.padding(9).background(LauncherStyle.accent.opacity(0.07), in: RoundedRectangle(cornerRadius: 12))
          .overlay(RoundedRectangle(cornerRadius: 12).stroke(LauncherStyle.accent.opacity(0.34),
            style: StrokeStyle(lineWidth: 1, dash: [4, 3])).allowsHitTesting(false))
      }
      Text(pane.instructions(app: name, reviewing: reviewing))
        .font(.system(size: 12.5)).foregroundColor(.secondary).lineSpacing(3).fixedSize(horizontal: false, vertical: true)
      HStack {
        Button("重新定位", action: reopen)
        Spacer()
        Button("返回方舟", action: done).buttonStyle(LauncherButtonStyle(primary: true))
      }.buttonStyle(LauncherButtonStyle())
    }.padding(16).frame(width: 284).fixedSize(horizontal: false, vertical: true)
      .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 17, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: 17, style: .continuous).stroke(Color.primary.opacity(0.10)).allowsHitTesting(false))
  }
}

@available(macOS 12, *)
private struct GuideHandle: NSViewRepresentable {
  let moved: () -> Void
  func makeNSView(context: Context) -> PanelDragArea { PanelDragArea() }
  func updateNSView(_ view: PanelDragArea, context: Context) { view.dragged = moved }
}

@available(macOS 12, *)
private struct GuideAppIcon: NSViewRepresentable {
  let app: URL
  func makeNSView(context: Context) -> DragIcon { DragIcon(app) }
  func updateNSView(_ view: DragIcon, context: Context) {}
}

/// Supply a file URL, not image data. Settings needs the actual signed app
/// bundle. A drop must never move the installed application.
@available(macOS 12, *)
final class DragIcon: NSImageView, NSDraggingSource {
  let application: URL
  init(_ url: URL) {
    application = url
    super.init(frame: .zero)
    image = NSWorkspace.shared.icon(forFile: url.path)
    imageScaling = .scaleProportionallyUpOrDown
    setAccessibilityLabel("拖动方舟图标到系统权限列表")
    toolTip = "按住图标，拖到系统设置的权限列表中"
  }
  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }
  override func resetCursorRects() { addCursorRect(bounds, cursor: .openHand) }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func mouseDown(with event: NSEvent) {}
  override func mouseDragged(with event: NSEvent) {
    guard application == Bundle.main.bundleURL, application.pathExtension == "app", let image else { return }
    let item = NSDraggingItem(pasteboardWriter: application as NSURL)
    item.setDraggingFrame(bounds, contents: image)
    beginDraggingSession(with: [item], event: event, source: self)
  }
  func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation {
    context == .outsideApplication ? .copy : []
  }
}
