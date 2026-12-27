import SwiftUI

enum CaptureAction {
  case mark(MarkOperation), sequence(Int)
  case tool(CaptureTool), style, change(CaptureStyle), pick, more, help
  case recognize(Bool), pin, scroll, record, undo, redo, copy, save, cancel
  case document(DocumentAction), compose(CompositionMode)
  case size, window, timer, delay(Int), selectAll, reselect, settings, clearPanel
}

@available(macOS 12, *)
struct CaptureToolbar: View {
  enum Layout: Int, CaseIterable { case full, regular, compact, narrow, minimal }
  let layout: Layout
  let selected: CaptureTool
  let style: CaptureStyle
  let live: Bool
  let undo: Bool
  let redo: Bool
  let send: (CaptureAction) -> Void

  var prepareText: (() -> Void)? = nil

  private var divider: some View { Rectangle().fill(Color.white.opacity(0.16)).frame(width: 1, height: 18).padding(.horizontal, 3) }
  private var tools: [CaptureTool] {
    switch layout {
    case .full: return CaptureTool.allCases
    case .regular: return [.select, .rectangle, .ellipse, .arrow, .pen, .text, .note, .mosaic, .cover, .lens]
    case .compact: return [.select, .rectangle, .arrow, .pen, .text, .cover]
    case .narrow: return [.select, .pen, .text, .cover]
    case .minimal: return [.select]
    }
  }

  // Symbols, translations and fonts affect the actual width. Never clip a command
  // at the edge of the screen. The overflow menu exposes every editing tool.
  @MainActor
  static func host(fitting width: CGFloat, doc: CaptureDocument, live: Bool, send: @escaping (CaptureAction) -> Void, prepareText: (() -> Void)? = nil) -> NSView {
    var layout = Layout.full
    while true {
      let view: NSView = NSHostingView(rootView: CaptureToolbar(layout: layout, selected: doc.tool, style: doc.style,
        live: live, undo: doc.canUndo, redo: doc.canRedo, send: send, prepareText: prepareText))
      guard view.fittingSize.width > width, let next = Layout(rawValue: layout.rawValue + 1) else { return view }
      layout = next
    }
  }

  var body: some View {
    CaptureCard(padding: 7) {
      HStack(spacing: 2) {
        ForEach(tools, id: \.self) { item in
          if item == .rectangle || (item == .mosaic && tools.count > 10) { divider }
          CaptureIcon(title: item.info.title + "  " + item.rawValue.uppercased(), symbol: item.info.icon,
                      on: item == selected) { send(.tool(item)) }
        }
        if layout != .minimal {
          Button { send(.style) } label: {
            HStack(spacing: 3) {
              Circle().fill(Color(nsColor: style.color.color)).frame(width: 16, height: 16).overlay(Circle().stroke(.white.opacity(0.72)))
              Image(systemName: "chevron.up").font(.system(size: 8, weight: .bold))
            }.frame(width: 34, height: 32).contentShape(Rectangle())
          }.buttonStyle(.plain).help("颜色与样式  ,").accessibilityLabel("颜色与样式")
        }
        if layout.rawValue <= Layout.compact.rawValue {
          divider
          CaptureIcon(title: "提取文字  X", symbol: "text.viewfinder") { send(.recognize(false)) }.onHover { if $0 { prepareText?() } }
          if layout == .full {
            CaptureIcon(title: "敏感遮挡  K", symbol: "eye.slash") { send(.document(.protect)) }
          }
          if layout == .full || layout == .regular {
            CaptureIcon(title: "识别二维码  Q", symbol: "qrcode.viewfinder") { send(.recognize(true)) }
            CaptureIcon(title: "贴图置顶  Y", symbol: "pin") { send(.pin) }
          }
          if live {
            if layout == .full || layout == .regular { CaptureIcon(title: "滚动长截图  J", symbol: "rectangle.portrait") { send(.scroll) } }
            Button { send(.record) } label: {
              HStack(spacing: 5) {
                Image(systemName: "video").foregroundColor(CaptureTheme.coral)
                Text("录屏").font(.system(size: 12))
              }.padding(.horizontal, 5).frame(height: 32).contentShape(Rectangle())
            }.buttonStyle(.plain).help("录制为 MP4  G")
          }
        }
        divider
        if layout != .minimal {
          CaptureIcon(title: "撤销  ⌘Z", symbol: "arrow.uturn.backward") { send(.undo) }.disabled(!undo)
          if layout != .narrow { CaptureIcon(title: "重做  ⇧⌘Z", symbol: "arrow.uturn.forward") { send(.redo) }.disabled(!redo) }
        }
        CaptureIcon(title: "更多操作", symbol: "ellipsis") { send(.more) }
        divider
        CaptureIcon(title: "取消截图  Esc", symbol: "xmark") { send(.cancel) }
        Button { send(.copy) } label: {
          HStack(spacing: 5) { Image(systemName: "checkmark"); Text("确定"); Image(systemName: "return").font(.caption) }
        }.buttonStyle(CaptureButtonStyle(accent: CaptureTheme.mint)).help("复制图片并结束  ↩")
      }.fixedSize()
    }
  }
}

@available(macOS 12, *)
struct CaptureStartBar: View {
  let intent: CaptureShortcut
  let live: Bool
  let send: (CaptureAction) -> Void
  var body: some View {
    VStack(spacing: 10) {
      CaptureCard(padding: 6) {
        HStack(spacing: 5) {
          if live {
            Button { send(.window) } label: { Label("窗口", systemImage: "macwindow") }
              .buttonStyle(CaptureButtonStyle(selected: intent == .window, compact: true)).help("空格或 W")
            Button { send(.timer) } label: { Label("延时", systemImage: "timer") }
              .buttonStyle(CaptureButtonStyle(compact: true)).help("U")
            Button { send(.record) } label: { Label("录屏", systemImage: "video") }
              .buttonStyle(CaptureButtonStyle(selected: intent == .record, compact: true)).help("G")
          } else {
            Button { send(.selectAll) } label: { Label("选择整张图片", systemImage: "viewfinder") }
              .buttonStyle(CaptureButtonStyle(compact: true)).help("⌘A")
          }
          CaptureIcon(title: "精确框选  S", symbol: "aspectratio", size: 28) { send(.size) }
          CaptureIcon(title: "截图设置", symbol: "slider.horizontal.3", size: 28) { send(.settings) }
        }
      }
      CaptureCard(padding: 11) {
        HStack(spacing: 12) {
          Image(systemName: intent.info.icon).foregroundColor(CaptureTheme.mint)
          Text(prompt)
          Text("1 – 4  复制颜色").foregroundColor(CaptureTheme.subtle)
          Button("Esc  退出") { send(.cancel) }.buttonStyle(.plain)
        }.font(.system(size: 12))
      }
    }.fixedSize()
  }

  private var prompt: String {
    switch intent {
    case .window: return "单击选中窗口"
    case .color: return "移动取色 · C 复制"
    case .screenshot: return "拖动框选"
    default: return "框选 · " + intent.info.title
    }
  }
}

@available(macOS 12, *)
struct CaptureMore: View {
  let live: Bool
  let send: (CaptureAction) -> Void
  @State private var group = "常用"
  var body: some View {
    CaptureCard(padding: 12) {
      VStack(spacing: 10) {
        CaptureChoices(options: ["常用", "标注", "图片与导出"], current: group, title: { $0 }) { group = $0 }
        LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], alignment: .leading, spacing: 3) {
          if group == "标注" {
            ForEach(CaptureTool.allCases, id: \.self) { tool in
              entry(tool.info.title, tool.info.icon, tool.rawValue.uppercased(), .tool(tool))
            }
            entry("调节样式", "slider.horizontal.3", ",", .style)
            entry("复制标注", "plus.square.on.square", "⌘D", .mark(.duplicate))
            entry("向前一层", "square.2.layers.3d.top.filled", "⌘]", .mark(.forward))
            entry("向后一层", "square.2.layers.3d.bottom.filled", "⌘[", .mark(.backward))
            entry("取色", "eyedropper", "I", .pick)
          } else if group == "图片与导出" {
            entry("图片拼接", "photo.on.rectangle", "⇧J", .compose(.layout))
            entry("美化图片", "wand.and.stars", "Z", .compose(.frame))
            entry("格式转换", "photo", "⇧⌘S", .compose(.format))
            entry("另存为 PNG", "square.and.arrow.down", "⌘S", .save)
            entry("转为 Excel", "tablecells", "E", .document(.table))
            entry("贴图置顶", "pin", "Y", .pin)
            entry("复制图片", "doc.on.doc", "⌘C", .copy)
          } else {
            entry("精确框选", "aspectratio", "S", .size)
            entry("调节样式", "slider.horizontal.3", ",", .style)
            entry("敏感遮挡", "eye.slash", "K", .document(.protect))
            entry("截图翻译", "character.book.closed", "U", .document(.translate))
            entry("转为 Excel", "tablecells", "E", .document(.table))
            entry("局部取字", "text.viewfinder", "X", .recognize(false))
            entry("识别二维码", "qrcode.viewfinder", "Q", .recognize(true))
            entry("贴图置顶", "pin", "Y", .pin)
            if live {
              entry("滚动长截图", "rectangle.portrait", "J", .scroll)
              entry("录屏", "video", "G", .record)
            }
            entry("撤销", "arrow.uturn.backward", "⌘Z", .undo)
            entry("重做", "arrow.uturn.forward", "⇧⌘Z", .redo)
            entry("重新框选", "crop", "⇧⌘R", .reselect)
            entry(live ? "选择全屏" : "整张图片", "viewfinder", "⌘A", .selectAll)
            entry("另存为 PNG", "square.and.arrow.down", "⌘S", .save)
            entry("美化图片", "wand.and.stars", "Z", .compose(.frame))
            entry("快捷键", "keyboard", "?", .help)
            entry("截图设置", "gearshape", "", .settings)
          }
        }.frame(height: 258, alignment: .top)
      }.frame(width: 318)
    }
  }

  private func entry(_ label: String, _ symbol: String, _ key: String, _ command: CaptureAction) -> some View {
    Button { send(command) } label: {
      HStack(spacing: 7) {
        Image(systemName: symbol).frame(width: 17).foregroundColor(CaptureTheme.mint)
        Text(label)
        Spacer()
        Text(key).foregroundColor(CaptureTheme.subtle).font(.system(size: 11))
      }.padding(.horizontal, 5).frame(height: 26).contentShape(Rectangle())
    }.buttonStyle(.plain).font(.system(size: 12))
  }
}
