import SwiftUI

@available(macOS 12, *)
struct StylePalette: View {
  let tool: CaptureTool
  let style: CaptureStyle
  let editing: Bool
  let sequence: Int
  let send: (CaptureAction) -> Void

  private func set<T>(_ key: WritableKeyPath<CaptureStyle, T>, _ value: T) {
    var next = style
    next[keyPath: key] = value
    send(.change(next))
  }

  private func row<T: Hashable>(_ title: String, _ key: WritableKeyPath<CaptureStyle, T>,
                                _ values: [T], _ labels: [String]) -> some View {
    HStack(spacing: 8) {
      Text(title).foregroundColor(CaptureTheme.subtle).frame(width: 52, alignment: .leading)
      CaptureChoices(options: values, current: style[keyPath: key], title: { labels[values.firstIndex(of: $0) ?? 0] }) {
        set(key, $0)
      }
    }
  }

  var body: some View {
    CaptureCard {
      VStack(alignment: .leading, spacing: 11) {
        HStack {
          Label(tool.info.title, systemImage: tool.info.icon)
          Spacer()
          CaptureIcon(title: "关闭样式", symbol: "xmark", size: 24) { send(.clearPanel) }
        }
        if tool != .blur && tool != .mosaic {
          HStack(spacing: 11) {
            ForEach(CaptureColor.palette, id: \.self) { color in
              Button { set(\.color, color) } label: {
                Circle().fill(Color(nsColor: color.color)).frame(width: 20, height: 20)
                  .overlay(Circle().stroke(.white.opacity(0.38), lineWidth: 1))
                  .overlay(Circle().stroke(Color.white, lineWidth: color == style.color ? 2 : 0).padding(-3))
              }.buttonStyle(.plain).accessibilityLabel(color.formatted(.hex))
            }
            CaptureIcon(title: "从底图吸取颜色  I", symbol: "eyedropper", size: 24) { send(.pick) }
          }
        }
        if tool.privacy {
          row(editing ? "下一笔" : "方式", \.brush, [false, true], ["框选", "涂抹"])
          if style.brush { row("笔径", \.diameter, [12, 28, 48, 80], ["12", "28", "48", "80"]) }
          if tool != .cover {
            row(tool == .blur ? "强度" : "格子", \.strength, [6, 12, 20, 32], ["6", "12", "20", "32"])
            Text("遮挡敏感内容，建议使用实色遮挡。").font(.caption).foregroundColor(CaptureTheme.subtle)
          } else {
            Text("不透明度 100% · 导出后不可还原").font(.caption).foregroundColor(CaptureTheme.mint)
          }
        } else if tool == .highlight {
          row("笔宽", \.width, [8, 16, 24, 36], ["8", "16", "24", "36"])
        } else if tool != .text && tool != .number {
          row("线宽", \.width, [1.5, 3, 5, 8], ["1.5", "3", "5", "8"])
        }
        if tool == .rectangle || (tool == .note && !style.ellipse) {
          row("圆角", \.radius, [0, 5, 10, 20], ["0", "5", "10", "20"])
        }
        if tool == .note { row("圈选", \.ellipse, [true, false], ["椭圆", "圆角矩形"]) }
        if tool == .rectangle || tool == .ellipse {
          row("填充", \.filled, [false, true], ["描边", "实心"])
        }
        if [.rectangle, .ellipse, .arrow].contains(tool) { row("线型", \.dashed, [false, true], ["实线", "虚线"]) }
        if tool.isText { row("字号", \.font, [14, 17, 21, 26], ["14", "17", "21", "26"]) }
        if tool.isText {
          HStack(spacing: 7) {
            Text("字形").foregroundColor(CaptureTheme.subtle).frame(width: 52, alignment: .leading)
            Button("加粗") { set(\.bold, style.bold != true) }.buttonStyle(CaptureButtonStyle(selected: style.bold == true, compact: true))
            if tool == .text {
              Button("对比底色") { set(\.textBackground, style.textBackground != true) }
                .buttonStyle(CaptureButtonStyle(selected: style.textBackground == true, compact: true))
            }
          }
        }
        if tool == .number {
          HStack(spacing: 7) {
            Text(editing ? "序号" : "起始").foregroundColor(CaptureTheme.subtle).frame(width: 52, alignment: .leading)
            CaptureIcon(title: "减一", symbol: "minus", size: 24) { send(.sequence(sequence - 1)) }.disabled(sequence <= 1)
            Text(String(sequence)).monospacedDigit().frame(width: 36)
            CaptureIcon(title: "加一", symbol: "plus", size: 24) { send(.sequence(sequence + 1)) }.disabled(sequence >= 999)
            Spacer()
            Button("从 1 开始") { send(.sequence(1)) }.buttonStyle(CaptureButtonStyle(compact: true))
          }
        }
        if editing && !tool.privacy {
          HStack(spacing: 6) {
            Button("复制标注") { send(.mark(.duplicate)) }
            Button("向前一层") { send(.mark(.forward)) }
            Button("向后一层") { send(.mark(.backward)) }
          }.buttonStyle(CaptureButtonStyle(compact: true))
        }
        if tool == .arrow { row("端点", \.arrow, [0, 1, 2], ["直线", "单向", "双向"]) }
        if tool == .lens { row("倍率", \.zoom, [1.5, 2, 3, 4], ["1.5×", "2×", "3×", "4×"]) }
      }.frame(width: 278)
    }
  }
}

@available(macOS 12, *)
struct CaptureHelp: View {
  let close: () -> Void
  var body: some View {
    CaptureCard {
      VStack(alignment: .leading, spacing: 11) {
        HStack { Label("快捷键", systemImage: "keyboard"); Spacer(); CaptureIcon(title: "关闭", symbol: "xmark", size: 24, run: close) }
        Text("框选前").foregroundColor(CaptureTheme.mint)
        Text("1–4  复制 HEX / RGB / HSL / HSB　 C  当前格式\n按住 ⇧ 连续取色　 方向键微调　 ⌘A 全屏\n空格 / W  选择窗口　 U  延时截图\nTab  切换吸附层级　 S  精确尺寸　 ⌥  暂停吸附")
        Text("标注").foregroundColor(CaptureTheme.mint)
        Text("V  选择　 R  矩形　 O  椭圆　 A  箭头　 P  画笔\nH  荧光笔　 T  文字　 B  圈注　 N  序号\nM  马赛克　 F  模糊　 D  遮挡　 L  局部放大\nI  吸取颜色　 ,  样式　 空格拖动选区　 ⇧ 等比\n⇧  画直线　 ⌘D  复制标注　 ⌘[ / ]  调整图层")
        Text("完成").foregroundColor(CaptureTheme.mint)
        Text("K  敏感遮挡　 U  翻译　 E  转为 Excel\nZ  美化　 ⇧J  拼图　 ⇧⌘S  格式转换\nX  取字　 Q  二维码　 Y  贴图　 J  长截图　 G  录屏\n⌘Z  撤销　 ⇧⌘Z  重做　 ⇧⌘R  重选　 ⌘S  另存\n回车或 ⌘C  复制截图　 Esc  返回或退出")
      }.lineSpacing(5).frame(width: 344, alignment: .leading)
    }
  }
}
