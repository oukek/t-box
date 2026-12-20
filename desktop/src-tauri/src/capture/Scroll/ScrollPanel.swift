import SwiftUI

@available(macOS 12.3, *)
@MainActor
final class ScrollModel: ObservableObject {
  @Published var summary: ScrollStitcher.Summary?
  @Published var status = "正在准备选区…"
  @Published var paused = false
  @Published var stopped = false
  @Published var busy = false
  enum Action { case undo, resume, pause, finish, save, close, preview }
  var send: ((Action) -> Void)?
}

@available(macOS 12.3, *)
struct ScrollPanel: View {
  @ObservedObject var model: ScrollModel
  let height: CGFloat
  var body: some View {
    CaptureCard {
      VStack(alignment: .leading, spacing: 12) {
        HStack {
          Label("滚动长截图", systemImage: "rectangle.portrait").font(.system(size: 15, weight: .semibold))
            .frame(maxWidth: .infinity, alignment: .leading).frame(height: 24).overlay(CaptureDragArea())
          CaptureIcon(title: "取消长截图", symbol: "xmark", size: 24) { model.send?(.close) }
        }
        HStack {
          if let s = model.summary {
            Text("\(s.width) × \(s.height) px").monospacedDigit().foregroundColor(CaptureTheme.mint)
            Spacer()
            Text("已拼 \(s.count) 段").foregroundColor(CaptureTheme.subtle)
          } else { Text("首帧准备中").foregroundColor(CaptureTheme.subtle) }
        }.font(.system(size: 12))
        ZStack {
          Color.black.opacity(0.21)
          if let preview = model.summary?.preview {
            Image(decorative: preview, scale: 1).resizable().scaledToFit().padding(8)
          } else { ProgressView().controlSize(.small) }
        }.frame(height: height).cornerRadius(10)
        Text(model.status).font(.system(size: 12)).foregroundColor(model.paused ? CaptureTheme.mint : CaptureTheme.subtle)
          .lineLimit(2).frame(height: 34, alignment: .leading)
        HStack(spacing: 6) {
          Button("撤回一段") { model.send?(.undo) }.disabled((model.summary?.count ?? 0) < 2)
          Button("完整预览") { model.send?(.preview) }.disabled(model.summary == nil)
          Button(model.paused ? "继续拼接" : "暂停") { model.send?(model.paused ? .resume : .pause) }
            .disabled(model.stopped)
        }.buttonStyle(CaptureButtonStyle(compact: true))
        HStack {
          Button("另存为…") { model.send?(.save) }.buttonStyle(CaptureButtonStyle())
          Button { model.send?(.finish) } label: {
            Label("完成并标注", systemImage: "checkmark").frame(maxWidth: .infinity)
          }.buttonStyle(CaptureButtonStyle(accent: CaptureTheme.mint))
        }.disabled(model.summary == nil)
      }.frame(width: 284).disabled(model.busy)
    }
  }
}
