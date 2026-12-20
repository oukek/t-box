import SwiftUI

@available(macOS 12, *)
struct SelectionSizePanel: View {
  let limit: CGSize
  let apply: (Int, Int, Bool) -> Void
  let close: () -> Void
  @State private var width: String
  @State private var height: String
  @State private var ratio: SelectionRatio?
  @FocusState private var editingWidth: Bool?

  init(doc: CaptureDocument, apply: @escaping (Int, Int, Bool) -> Void, close: @escaping () -> Void) {
    let crop = doc.selection.isEmpty ? doc.geometry.extent : doc.selection
    limit = doc.geometry.extent.size
    self.apply = apply
    self.close = close
    _width = State(initialValue: String(Int(crop.width)))
    _height = State(initialValue: String(Int(crop.height)))
    _ratio = State(initialValue: doc.ratio)
  }

  private var valid: Bool {
    guard let w = Int(width), let h = Int(height) else { return false }
    return (1...Int(limit.width)).contains(w) && (1...Int(limit.height)).contains(h)
  }

  private func field(_ horizontal: Bool) -> some View {
    let label = horizontal ? "宽度" : "高度"
    let binding = Binding<String>(get: { horizontal ? width : height }, set: { raw in
      let input = String(raw.filter { $0.isASCII && $0.isNumber }.prefix(6))
      if horizontal { width = input } else { height = input }
      if let ratio, let n = Int(input), n > 0 {
        if horizontal { height = String(max(1, Int((CGFloat(n) / ratio.value).rounded()))) }
        else { width = String(max(1, Int((CGFloat(n) * ratio.value).rounded()))) }
      }
    })
    return HStack {
      Text(horizontal ? "宽" : "高").foregroundColor(CaptureTheme.subtle)
      TextField(label, text: binding).textFieldStyle(.plain).monospacedDigit().focused($editingWidth, equals: horizontal)
        .onSubmit { submit() }
      Text("px").foregroundColor(CaptureTheme.subtle)
    }.padding(9).background(Color.black.opacity(0.18)).cornerRadius(8)
      .overlay(RoundedRectangle(cornerRadius: 8).stroke(CaptureTheme.mint.opacity(editingWidth == horizontal ? 0.8 : 0.12)))
  }

  private func submit() {
    if valid, let w = Int(width), let h = Int(height) { apply(w, h, ratio != nil) }
  }

  var body: some View {
    CaptureCard {
      VStack(alignment: .leading, spacing: 14) {
        HStack {
          Label("精确框选", systemImage: "aspectratio").font(.headline)
          Spacer()
          CaptureIcon(title: "关闭", symbol: "xmark", size: 24, run: close)
        }
        HStack(spacing: 8) {
          field(true)
          CaptureIcon(title: ratio == nil ? "锁定宽高比" : "解除锁定", symbol: ratio == nil ? "lock.open" : "lock.fill",
                      on: ratio != nil, size: 24) {
            ratio = ratio == nil ? SelectionRatio(Int(width) ?? 1, Int(height) ?? 1) : nil
          }
          field(false)
        }
        HStack(spacing: 5) {
          ForEach(["1:1", "4:3", "3:2", "16:9", "9:16", "3:4"], id: \.self) { name in
            let pair = name.split(separator: ":").compactMap { Int($0) }
            let preset = SelectionRatio(pair[0], pair[1])
            Button(name) {
              ratio = preset
              let size = preset.size(CGSize(width: Int(width) ?? Int(limit.width), height: 0), within: limit)
              width = String(Int(size.width))
              height = String(Int(size.height))
            }.buttonStyle(CaptureButtonStyle(selected: preset == ratio, compact: true))
          }
        }
        Text(valid ? (ratio == nil ? "以原图像素设置范围" : "拖动选区边缘时保持比例") : "请输入 1 至 \(Int(limit.width)) 的宽度和 1 至 \(Int(limit.height)) 的高度")
          .font(.caption).foregroundColor(valid ? CaptureTheme.subtle : CaptureTheme.coral)
        HStack {
          Spacer()
          Button("取消", action: close).buttonStyle(CaptureButtonStyle())
          Button("应用尺寸", action: submit).buttonStyle(CaptureButtonStyle(accent: CaptureTheme.mint)).disabled(!valid)
        }
      }.frame(width: 360).onAppear { editingWidth = true }
    }
  }
}
