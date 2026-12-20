import SwiftUI

enum DocumentAction: String, CaseIterable {
  case protect = "敏感遮挡", table = "表格", translate = "翻译"
  var symbol: String {
    switch self {
    case .protect: return "eye.slash"
    case .table: return "tablecells"
    case .translate: return "character.book.closed"
    }
  }
}

@available(macOS 12, *)
@MainActor
final class DocumentReview: ObservableObject {
  let tool: DocumentAction
  let translation: CaptureTranslation
  @Published var loading = true
  @Published var error = ""
  @Published var cells = [[String]]()
  @Published var regions = [SensitiveRegion]()
  @Published var selected = Set(SensitiveRegion.Kind.allCases)
  var chosen: [SensitiveRegion] { regions.filter { selected.contains($0.kind) } }
  var close: () -> Void = {}
  var copy: (String) -> Void = { _ in }
  var save: ([[String]]) -> Void = { _ in }
  var redact: ([SensitiveRegion]) -> Void = { _ in }
  var highlight: ([CGRect]) -> Void = { _ in }
  var retry: () -> Void = {}

  init(_ tool: DocumentAction, request: TranslationRequest?) {
    self.tool = tool
    translation = CaptureTranslation(request)
  }

  func complete(_ page: RecognizedPage, error: String? = nil, editedText: String? = nil) {
    loading = false
    guard !page.rows.isEmpty else { self.error = error ?? "没有检测到可用文字，请调整选区。"; return }
    switch tool {
    case .protect:
      regions = page.sensitive
      highlight(chosen.map(\.rect))
    case .table:
      if page.rows.count > 1000 || page.rows.contains(where: { $0.count > 64 }) {
        self.error = "最多识别 1000 行、64 列，请缩小选区。"
        return
      }
      let table = page.table()
      if (table.first?.count ?? 0) > 64 { self.error = "识别出的列数过多，请缩小选区。"; return }
      cells = table
    case .translate:
      translation.source = editedText ?? page.text
      translation.check()
    }
  }
}

@available(macOS 12, *)
struct DocumentPanel: View {
  @ObservedObject var model: DocumentReview
  let size: CGSize

  var body: some View {
    CaptureCard {
      VStack(alignment: .leading, spacing: 12) {
        HStack {
          Label(model.tool.rawValue, systemImage: model.tool.symbol).font(.headline)
          Spacer()
          Text(model.tool == .translate ? "先取字，再确认发送" : "仅在本机").font(.caption).foregroundColor(CaptureTheme.mint)
          CaptureIcon(title: "返回截图", symbol: "xmark", size: 24, run: model.close)
        }
        if model.loading || !model.error.isEmpty {
          VStack(spacing: 15) {
            if model.loading {
              ProgressView().controlSize(.small)
              Text("正在识别选区…")
            } else {
              Text(model.error)
              Button("重新识别", action: model.retry).buttonStyle(CaptureButtonStyle())
            }
            Button("返回标注", action: model.close).buttonStyle(CaptureButtonStyle())
          }.frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
          switch model.tool {
          case .protect: protection
          case .table: CapturedTable(model: model)
          case .translate: TranslationPanel(model: model.translation, copy: model.copy, close: model.close)
          }
        }
      }.frame(width: size.width, height: size.height)
    }
  }

  private var protection: some View {
    VStack(alignment: .leading, spacing: 10) {
      Text(model.regions.isEmpty ? "未发现常见敏感信息" : "已在选区内标出疑似敏感信息")
      ForEach(SensitiveRegion.Kind.allCases, id: \.self) { kind in
        let count = model.regions.filter { $0.kind == kind }.count
        Button {
          if model.selected.contains(kind) { model.selected.remove(kind) } else { model.selected.insert(kind) }
          model.highlight(model.chosen.map(\.rect))
        } label: {
          HStack {
            Image(systemName: count > 0 && model.selected.contains(kind) ? "checkmark.circle.fill" : "circle")
              .foregroundColor(CaptureTheme.mint)
            Text(kind.rawValue)
            Spacer()
            Text("\(count) 处")
          }.padding(9).background(Color.white.opacity(0.055)).cornerRadius(8).contentShape(Rectangle())
        }.buttonStyle(.plain).disabled(count == 0).opacity(count == 0 ? 0.45 : 1)
      }
      Text("可能漏识别或覆盖同一行的其他文字。请在完成截图前检查，也可按 D 手动补挡。")
        .foregroundColor(CaptureTheme.subtle).font(.caption).fixedSize(horizontal: false, vertical: true)
      Spacer(minLength: 0)
      HStack {
        Button("返回标注", action: model.close).buttonStyle(CaptureButtonStyle())
        Spacer()
        Button("实色遮挡 \(model.chosen.count) 处") { model.redact(model.chosen) }
          .buttonStyle(CaptureButtonStyle(accent: CaptureTheme.mint)).disabled(model.chosen.isEmpty)
      }
    }
  }
}

@available(macOS 12, *)
private struct CapturedTable: View {
  @ObservedObject var model: DocumentReview
  var body: some View {
    let count = model.cells.first?.count ?? 0
    VStack(alignment: .leading, spacing: 11) {
      Text("\(model.cells.count) 行 × \(count) 列 · 点击单元格校对，注意核对合并单元格和空白列。")
        .font(.caption).foregroundColor(CaptureTheme.subtle)
      ScrollView([.horizontal, .vertical]) {
        LazyVStack(spacing: 2) {
          ForEach(model.cells.indices, id: \.self) { row in
            HStack(spacing: 2) {
              Text("\(row + 1)").font(.caption).foregroundColor(CaptureTheme.subtle).frame(width: 30)
              ForEach(0..<count, id: \.self) { col in
                TextField("", text: $model.cells[row][col]).textFieldStyle(.plain)
                  .padding(7).frame(width: 145).background(Color.white.opacity(row == 0 ? 0.12 : 0.055))
                  .accessibilityLabel("第 \(row + 1) 行，第 \(col + 1) 列")
              }
            }
          }
        }
      }.frame(maxWidth: .infinity, maxHeight: .infinity).background(Color.black.opacity(0.18)).cornerRadius(9)
      HStack {
        Button("返回标注", action: model.close).buttonStyle(CaptureButtonStyle())
        Spacer()
        Button("复制表格") { model.copy(CaptureSpreadsheet.pasteboard(model.cells)) }.buttonStyle(CaptureButtonStyle())
        Button("导出 Excel…") { model.save(model.cells) }.buttonStyle(CaptureButtonStyle(accent: CaptureTheme.mint))
      }
    }
  }
}

@available(macOS 12, *)
private struct TranslationPanel: View {
  @ObservedObject var model: CaptureTranslation
  let copy: (String) -> Void
  let close: () -> Void
  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack {
        Text("原文 · 可修改")
        Spacer()
        Text("\(model.source.utf16.count) / 4000").monospacedDigit().font(.caption)
          .foregroundColor(model.valid ? CaptureTheme.subtle : CaptureTheme.coral)
      }
      CaptureTextEditor(text: $model.source, close: close).disabled(model.busy && model.available).frame(minHeight: 70)
        .background(Color.black.opacity(0.2)).cornerRadius(9)
      LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 5), count: 5), spacing: 5) {
        ForEach(CaptureTranslation.languages, id: \.0) { code, label in
          Button(label) { model.target = code }.buttonStyle(CaptureButtonStyle(selected: model.target == code, compact: true))
        }
      }.disabled(model.busy)
      if model.response.isEmpty {
        Text("点击翻译后，仅将上方文字和目标语言发送至方舟 AI，按当前账号额度规则处理。请先移除敏感内容。")
          .font(.caption).foregroundColor(CaptureTheme.subtle).fixedSize(horizontal: false, vertical: true)
      } else {
        ScrollView {
          Text(verbatim: model.response).textSelection(.enabled).lineSpacing(4)
            .frame(maxWidth: .infinity, alignment: .leading).padding(10)
        }.background(CaptureTheme.mint.opacity(0.08)).cornerRadius(9)
      }
      if !model.status.isEmpty { Text(model.status).font(.caption).foregroundColor(CaptureTheme.mint) }
      HStack {
        Button("复制原文") { copy(model.source) }.buttonStyle(CaptureButtonStyle()).disabled(model.source.isEmpty)
        Spacer()
        if model.busy { ProgressView().controlSize(.small) }
        else if !model.available {
          Button("重新检查") { model.check() }.buttonStyle(CaptureButtonStyle())
        } else if !model.response.isEmpty {
          Button("复制译文") { copy(model.response) }.buttonStyle(CaptureButtonStyle(accent: CaptureTheme.mint))
        } else {
          Button("翻译") { model.translate() }.buttonStyle(CaptureButtonStyle(accent: CaptureTheme.mint)).disabled(!model.valid)
        }
      }
    }
  }
}

@available(macOS 12, *)
struct CaptureTextEditor: NSViewRepresentable {
  @Binding var text: String
  var close: () -> Void
  var confirm: (() -> Void)? = nil
  func makeNSView(context: Context) -> NSScrollView {
    let box = NSScrollView()
    box.drawsBackground = false
    box.hasVerticalScroller = true
    box.autohidesScrollers = true
    let input = AnnotationInput(frame: NSRect(x: 0, y: 0, width: 300, height: 80), color: .white, font: .systemFont(ofSize: 14))
    input.multiline = true
    input.finish = { accepted in if accepted { confirm?() } else { close() } }
    input.minSize = NSSize(width: 0, height: 70)
    input.maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude)
    input.autoresizingMask = .width
    input.string = text
    input.textChanged = { value in text = value }
    box.documentView = input
    return box
  }
  func updateNSView(_ view: NSScrollView, context: Context) {
    (view.documentView as? NSTextView)?.isEditable = context.environment.isEnabled
  }
}
