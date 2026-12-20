import SwiftUI

@available(macOS 12, *)
@MainActor
final class RecognitionModel: ObservableObject {
  @Published var result: RecognitionResult?
  @Published var text = ""
  var qr = false
  var close: (() -> Void)?
  var copy: ((String) -> Void)?
  var tool: ((DocumentAction) -> Void)?
  var retry: (() -> Void)?
}

@available(macOS 12, *)
struct RecognitionPanel: View {
  @ObservedObject var model: RecognitionModel
  var body: some View {
    CaptureCard {
      VStack(alignment: .leading, spacing: 12) {
        HStack {
          Label(model.qr ? "识别二维码" : "提取文字", systemImage: model.qr ? "qrcode.viewfinder" : "text.viewfinder")
            .font(.system(size: 15, weight: .semibold))
          Spacer()
          Text("仅在本机").foregroundColor(CaptureTheme.mint).font(.caption)
          CaptureIcon(title: "返回截图  Esc", symbol: "xmark", size: 24) { model.close?() }
        }
        Group {
          switch model.result {
          case nil:
            VStack(spacing: 12) {
              ProgressView().controlSize(.small)
              Text("正在识别选区…").foregroundColor(CaptureTheme.subtle)
              Button("取消识别") { model.close?() }.buttonStyle(CaptureButtonStyle())
            }
          case .failed(let message): retry(message)
          case .text(let result):
            if result.isEmpty { retry("没有识别到文字，试试缩小选区。") }
            else {
              CaptureTextEditor(text: $model.text, close: { model.close?() }, confirm: { model.copy?(model.text) })
                .padding(4).background(Color.black.opacity(0.2)).cornerRadius(9)
            }
          case .codes(let codes):
            if codes.isEmpty { retry("未找到完整、未被遮挡的二维码。") }
            else {
              ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                  ForEach(codes, id: \.value) { code in
                    VStack(alignment: .leading, spacing: 9) {
                      if let url = code.webURL {
                        Text(verbatim: (url.scheme ?? "") + " · " + (url.host ?? "")).foregroundColor(CaptureTheme.mint)
                      }
                      Text(verbatim: code.value).textSelection(.enabled).font(.system(size: 13))
                        .lineSpacing(3).fixedSize(horizontal: false, vertical: true)
                      HStack {
                        Button("复制内容") { model.copy?(code.value) }
                          .buttonStyle(CaptureButtonStyle(accent: CaptureTheme.mint, compact: true))
                        if let url = code.webURL {
                          Button("在浏览器打开") { model.close?(); NSWorkspace.shared.open(url) }
                            .buttonStyle(CaptureButtonStyle(compact: true))
                        }
                      }
                    }.frame(maxWidth: .infinity, alignment: .leading).padding(11)
                      .background(Color.black.opacity(0.17)).cornerRadius(10)
                  }
                }
              }
            }
          }
        }.frame(maxWidth: .infinity, maxHeight: .infinity)
        if case .text(let value) = model.result, !value.isEmpty {
          HStack(spacing: 6) {
            ForEach(DocumentAction.allCases, id: \.self) { action in
              Button { model.tool?(action) } label: { Label(action.rawValue, systemImage: action.symbol) }
                .buttonStyle(CaptureButtonStyle(compact: true))
            }
          }
        }
        HStack {
          Button("返回标注") { model.close?() }.buttonStyle(CaptureButtonStyle())
          Spacer()
          if case .text(let value) = model.result, !value.isEmpty {
            Button("复制文字  ⌘↵") { model.copy?(model.text) }
              .buttonStyle(CaptureButtonStyle(accent: CaptureTheme.mint))
              .disabled(model.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
          }
        }
      }.frame(width: 306, height: 335)
    }
  }
  private func retry(_ message: String) -> some View {
    VStack(spacing: 15) {
      Text(message).foregroundColor(CaptureTheme.subtle).multilineTextAlignment(.center)
      Button("重新识别") { model.retry?() }.buttonStyle(CaptureButtonStyle())
    }
  }
}
