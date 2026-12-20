import SwiftUI

@available(macOS 12, *)
@MainActor
final class FinderProgressPanel {
  private var window: NSPanel?

  func present(model: FinderController, cancellable: Bool) {
    guard let screen = NSScreen.main else { return }
    let area = screen.visibleFrame.insetBy(dx: 16, dy: 16)
    let width = min(340, area.width)
    let panel = NSPanel(contentRect: .init(x: area.maxX - width, y: area.maxY - 90, width: width, height: 90),
      styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    panel.isReleasedWhenClosed = false
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hasShadow = true
    panel.hidesOnDeactivate = false
    panel.level = .floating
    panel.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary, .transient, .ignoresCycle]
    panel.contentView = NSHostingView(rootView: FinderProgressView(model: model, cancellable: cancellable)
      .padding(15).frame(width: width, height: 90).background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16)))
    window = panel
    panel.orderFrontRegardless()
  }

  func close() {
    window?.orderOut(nil)
    window?.contentView = nil
    window = nil
  }
}

@available(macOS 12, *)
private struct FinderProgressView: View {
  @ObservedObject var model: FinderController
  let cancellable: Bool
  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack {
        Label(model.cancelling ? "正在取消…" : model.working, systemImage: cancellable ? "doc.zipper" : "doc.on.doc")
          .font(.system(size: 13, weight: .semibold))
        Spacer()
        if let value = model.progress {
          Text("\(Int(value))%").monospacedDigit().foregroundColor(.secondary)
        }
        if cancellable {
          Button("取消") { model.cancel() }.buttonStyle(LauncherButtonStyle()).disabled(model.cancelling)
        }
      }
      if let value = model.progress { MacTrack(percent: value) }
      else { ProgressView().progressViewStyle(.linear).tint(LauncherStyle.accent).controlSize(.small) }
    }
  }
}
