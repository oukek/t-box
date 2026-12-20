import SwiftUI

@available(macOS 12, *)
extension CaptureController {
  func showHistory() {
    guard let history, let area = preferredScreen?.visibleFrame, !raiseIfActive() else { return }
    let panel = CapturePanel(frame: .zero, level: .floating)
    message = panel
    let close = { [weak self, weak history] in
      history?.clearSession()
      self?.dismissMessage()
    }
    let use: (CaptureOutputAction) -> Void = { [weak self, weak history] action in
      history?.loadImage { [weak self] data in
        close()
        self?.useImage(data, action: action)
      }
    }
    history.load()
    panel.dismiss = close
    panel.onKey = { [weak history] event in
      if event.keyCode == 53 {
        if history?.editingName != nil { history?.editingName = nil }
        else if history?.confirmation == true { history?.confirmation = false }
        else { close() }
        return true
      }
      return false
    }
    let size = CGSize(width: min(area.width - 70, 780), height: min(area.height - 80, 482))
    panel.host(HistoryPanel(model: history, size: size, close: close, use: use), centeredOn: area.center, in: area)
    panel.makeKeyAndOrderFront(nil)
  }
}

@available(macOS 12, *)
struct HistoryPanel: View {
  @ObservedObject var model: CaptureHistory
  let size: CGSize
  let close: () -> Void
  let use: (CaptureOutputAction) -> Void
  @FocusState private var search: Bool

  private var searchAction: String {
    if model.scanning { return "停止识别" }
    if model.scanned == 0 { return "搜图中文字" }
    return model.scanned == model.rows.count ? "清除识别结果" : "继续识别"
  }

  var body: some View {
    CaptureCard {
      VStack(alignment: .leading, spacing: 12) {
        HStack {
          Label("截图历史", systemImage: "photo.on.rectangle.angled").font(.headline)
          Text("\(model.rows.count) / 50").font(.caption).foregroundColor(CaptureTheme.subtle)
          Spacer()
          Button(model.enabled ? "暂停记录" : "开启记录") { model.toggle() }
            .buttonStyle(CaptureButtonStyle(selected: !model.enabled, compact: true))
          Button("清空…") { model.confirmation = true }.buttonStyle(CaptureButtonStyle(compact: true)).disabled(model.rows.isEmpty)
          CaptureIcon(title: "关闭", symbol: "xmark", size: 26, run: close)
        }
        HStack(spacing: 15) {
          VStack(spacing: 8) {
            HStack {
              Image(systemName: "magnifyingglass").foregroundColor(CaptureTheme.subtle)
              TextField(model.scanned > 0 || model.scanning ? "名称、日期、尺寸或图中文字" : "名称、日期或尺寸", text: $model.query).textFieldStyle(.plain).focused($search)
                .onChange(of: model.query) { _ in model.select(model.filtered.first?.id) }
                .onSubmit { if model.selected != nil { use(.edit) } }
            }.padding(9).background(Color.black.opacity(0.19)).cornerRadius(8)
            if !model.rows.isEmpty {
              HStack(spacing: 6) {
                Button(action: model.searchContents) {
                  Label(searchAction, systemImage: model.scanning ? "stop.circle" : "text.viewfinder")
                }.buttonStyle(CaptureButtonStyle(compact: true)).disabled(model.loading)
                  .help("仅在本机逐张识别，关闭历史窗口后清除识别文字。")
                Spacer(minLength: 0)
                if model.scanning { ProgressView().controlSize(.small) }
                Text(model.scanning || model.scanned > 0 ? "\(model.scanned)/\(model.rows.count)" : "仅本机")
                  .font(.caption).monospacedDigit().foregroundColor(CaptureTheme.subtle)
              }
            }
            ScrollView {
              LazyVStack(spacing: 3) {
                ForEach(model.filtered) { item in
                  Button { model.select(item.id) } label: {
                    HStack(spacing: 10) {
                      if let bytes = item.thumbnail, let image = NSImage(data: bytes) {
                        Image(nsImage: image).resizable().scaledToFit().frame(width: 56, height: 46).cornerRadius(5)
                      }
                      VStack(alignment: .leading, spacing: 4) {
                        Text(verbatim: item.summary).lineLimit(1)
                        Text(CaptureHistory.date(item.date)).font(.caption).foregroundColor(CaptureTheme.subtle)
                        Text(item.detail).font(.caption2).foregroundColor(CaptureTheme.subtle)
                      }
                      Spacer(minLength: 0)
                    }.padding(8).contentShape(Rectangle())
                      .background(CaptureTheme.mint.opacity(item.id == model.selected ? 0.15 : 0)).cornerRadius(9)
                  }.buttonStyle(.plain)
                }
              }
            }
          }.frame(width: min(248, size.width * 0.35))
          Divider()
          VStack(spacing: 10) {
            ZStack {
              RoundedRectangle(cornerRadius: 12).fill(Color.black.opacity(0.2))
              if let image = model.preview {
                Image(nsImage: image).resizable().scaledToFit().padding(12)
              } else if model.loading { ProgressView() }
              else if model.failed { Button("重试") { model.load() }.buttonStyle(CaptureButtonStyle()) }
              else if model.selected == nil {
                VStack(spacing: 14) {
                  Image(systemName: "photo.on.rectangle").font(.system(size: 32)).foregroundColor(CaptureTheme.mint)
                  Text(model.query.isEmpty ? (model.enabled ? "完成截图后可在这里查看" : "开启后在本机加密保存成图") : model.scanning ? "正在本机查找图片中的文字…" : "没有匹配的截图")
                }
              }
            }
            HStack(spacing: 8) {
              CaptureIcon(title: "重命名", symbol: "pencil") { model.editingName = model.rows.first { $0.id == model.selected }?.summary }
              CaptureIcon(title: "删除选中截图", symbol: "trash", tint: CaptureTheme.coral) { model.remove(all: false) }
              Spacer()
              CaptureIcon(title: "保存", symbol: "square.and.arrow.down") { use(.save) }
              CaptureIcon(title: "贴图", symbol: "pin") { use(.pin) }
              Button("复制") { use(.copy) }.buttonStyle(CaptureButtonStyle())
              Button("重新标注") { use(.edit) }.buttonStyle(CaptureButtonStyle(accent: CaptureTheme.mint))
            }.disabled(model.selected == nil || model.loading)
          }
        }
        Text(model.message.isEmpty ? "仅本机 · 仅保留合成后的截图，每张至多 12 MB · 重新标注无法恢复已遮挡的内容" : model.message)
          .font(.caption).foregroundColor(model.message.isEmpty ? CaptureTheme.subtle : CaptureTheme.coral)
      }.frame(width: size.width, height: size.height).onAppear { search = true }
        .disabled(model.confirmation || model.editingName != nil)
        .overlay {
          if model.confirmation || model.editingName != nil {
            Color.black.opacity(0.48).cornerRadius(12).onTapGesture { model.confirmation = false; model.editingName = nil }
            if model.confirmation {
              CaptureMessage(title: "清空截图历史？", detail: "仅清空当前账号在这台 Mac 上的截图记录，已另存的文件和剪贴板历史不受影响。", actions: [
                .init("取消") { model.confirmation = false }, .init("清空", CaptureTheme.coral) { model.remove(all: true) },
              ])
            } else {
              CaptureCard {
                VStack(alignment: .leading, spacing: 12) {
                  Text("重命名截图").font(.headline)
                  TextField("名称", text: Binding(get: { model.editingName ?? "" }, set: { model.editingName = String($0.prefix(80)) }))
                    .textFieldStyle(.plain).onSubmit { model.rename() }.padding(9).background(Color.black.opacity(0.2)).cornerRadius(7)
                  HStack {
                    Spacer()
                    Button("取消") { model.editingName = nil }.buttonStyle(CaptureButtonStyle())
                    Button("保存") { model.rename() }.buttonStyle(CaptureButtonStyle(accent: CaptureTheme.mint))
                  }
                }.frame(width: 282)
              }
            }
          }
        }
    }
  }
}
