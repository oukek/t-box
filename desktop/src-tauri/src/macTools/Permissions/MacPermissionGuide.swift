import SwiftUI

@available(macOS 12, *)
struct MacPermissionGuide: View {
  let pane: MacSettings.Pane
  let reviewing: Bool
  let app: URL?
  let moved: () -> Void
  let reopen: () -> Void
  let done: () -> Void
  var version = ProcessInfo.processInfo.operatingSystemVersion

  @State private var feedback: MacGuideFeedback = .idle
  private var major: Int { version.majorVersion }
  private var name: String { app?.deletingPathExtension().lastPathComponent ?? "T方舟" }
  private var addition: MacSettings.Pane.Addition { reviewing || app == nil ? .none : pane.addition(on: version) }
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
      if addition != .none, let app { applicationCard(app) }
      Text(pane.instructions(app: name, reviewing: reviewing, major: major))
        .font(.system(size: 12.5)).foregroundColor(.secondary).lineSpacing(3).fixedSize(horizontal: false, vertical: true)
      HStack {
        Button("重新定位") { feedback = .idle; reopen() }
        Spacer()
        Button("返回方舟", action: done).buttonStyle(LauncherButtonStyle(primary: true))
      }.buttonStyle(LauncherButtonStyle())
    }.padding(16).frame(width: 284).fixedSize(horizontal: false, vertical: true)
      .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 17, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: 17, style: .continuous).stroke(Color.primary.opacity(0.10)).allowsHitTesting(false))
  }

  private func applicationCard(_ url: URL) -> some View {
    let draggable = addition == .pickerAndDrag && feedback == .idle
    return VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 8) {
        if draggable {
          GuideAppIcon(app: url) { feedback = .drop($0) }.frame(width: 38, height: 38)
        } else {
          Image(nsImage: NSWorkspace.shared.icon(forFile: url.path))
            .resizable().scaledToFit().frame(width: 38, height: 38).allowsHitTesting(false)
        }
        VStack(alignment: .leading, spacing: 3) {
          Text(verbatim: url.lastPathComponent).fontWeight(.medium).lineLimit(1).truncationMode(.middle)
          Text(verbatim: url.deletingLastPathComponent().path).font(.caption)
            .foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
        }.help(url.path)
        Spacer(minLength: 0)
        Button(feedback == .copied ? "已复制" : "复制路径") {
          feedback = MacGuideFeedback.copyPath(url, to: .general)
        }.buttonStyle(LauncherButtonStyle()).fixedSize()
      }
      Text(feedback.hint(draggable: draggable))
        .font(.callout).foregroundColor(LauncherStyle.accent).lineSpacing(2)
        .fixedSize(horizontal: false, vertical: true).frame(minHeight: 39, alignment: .topLeading)
    }.padding(10).background(LauncherStyle.accent.opacity(0.07), in: RoundedRectangle(cornerRadius: 12))
  }
}

// An accepted drop only means the destination received a URL. It never
// establishes that Settings changed access for the running process.
enum MacGuideFeedback: Equatable {
  case idle, dropped, rejected, copied, failed

  static func drop(_ operation: NSDragOperation) -> Self {
    operation.isEmpty ? .rejected : .dropped
  }

  @MainActor static func copyPath(_ url: URL, to board: NSPasteboard) -> Self {
    guard url == Bundle.main.bundleURL, url.isFileURL, url.pathExtension == "app" else { return .failed }
    let item = NSPasteboardItem()
    guard item.setString(url.path, forType: .string),
          item.setData(Data(), forType: .init("org.nspasteboard.TransientType")) else { return .failed }
    board.clearContents()
    return board.writeObjects([item]) ? .copied : .failed
  }

  func hint(draggable: Bool) -> String {
    switch self {
    case .idle: return draggable ? "列表中没有方舟？点「＋」选择上面的应用，也可拖入图标。" : "列表中没有方舟？点「＋」，选择上面的应用。"
    case .dropped: return "请检查列表里的开关。没有出现方舟时，点「＋」选择应用。"
    case .rejected: return "未接收拖放。若列表中没有方舟，请点「＋」选择应用。"
    case .copied: return "如出现文件选择窗口，按 ⇧⌘G，粘贴路径后按回车。"
    case .failed: return "未复制路径，请在列表中按上面的名称选择应用。"
    }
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
  let ended: (NSDragOperation) -> Void
  func makeNSView(context: Context) -> DragIcon { DragIcon(app) }
  func updateNSView(_ view: DragIcon, context: Context) { view.ended = ended }
}

/// Supply a file URL, not image data. Settings needs the actual signed app
/// bundle. A drop must never move the installed application.
@available(macOS 12, *)
final class DragIcon: NSImageView, NSDraggingSource {
  let application: URL
  var ended: ((NSDragOperation) -> Void)?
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
    guard application == Bundle.main.bundleURL, application.pathExtension == "app", let image else { ended?([]); return }
    let item = NSDraggingItem(pasteboardWriter: application as NSURL)
    item.setDraggingFrame(bounds, contents: image)
    beginDraggingSession(with: [item], event: event, source: self)
  }
  func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation {
    context == .outsideApplication ? .copy : []
  }
  func draggingSession(_ session: NSDraggingSession, endedAt point: NSPoint, operation: NSDragOperation) {
    ended?(operation)
  }
}
