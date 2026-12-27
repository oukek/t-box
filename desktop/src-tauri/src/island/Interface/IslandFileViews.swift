import SwiftUI
import Quartz
import UniformTypeIdentifiers

@available(macOS 12, *)
struct IslandDropView: View {
  @ObservedObject var model: IslandModel
  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack {
        Label(model.textDrag ? "松开文字或链接" : "松开文件以执行操作", systemImage: "folder")
        Spacer()
        Text("拖离取消").foregroundColor(IslandColor.muted)
      }.font(.callout).frame(height: 20)
      HStack(spacing: 10) {
        ForEach(IslandDrop.allCases, id: \.rawValue) { item in
          let active = item == model.target
          let color = item == .shelf ? IslandColor.blue : item == .airDrop ? IslandColor.gold : IslandColor.mint
          VStack(spacing: 8) {
            Image(systemName: item.symbol).font(.system(size: 22, weight: .medium)).foregroundColor(color)
            Text(model.textDrag ? ["收集","智能处理","翻译"][item.rawValue] : item.name).font(.system(size: 14, weight: .semibold))
            Text(model.textDrag ? ["加入当前分组","选择接收模块","确认后提交"][item.rawValue] : item.hint).foregroundColor(IslandColor.muted).font(.caption)
          }.frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(RoundedRectangle(cornerRadius: 15).fill(active ? color.opacity(0.13) : IslandColor.tile))
            .overlay(RoundedRectangle(cornerRadius: 15).stroke(active ? color : .white.opacity(0.18),
              style: .init(lineWidth: active ? 1.5 : 1, dash: [5, 4])))
        }
      }
    }.padding(.horizontal, 18).padding(.top, 22).padding(.bottom, 14)
  }
}

@available(macOS 12, *)
struct IslandShelf: View {
  let model: IslandModel
  @ObservedObject var files: IslandFiles
  var compact = false
  private var chosen: Bool { !files.selected.isEmpty && files.urls.count == files.selected.count && !files.busy }

  var body: some View {
    if let preview = files.preview, let item = files.items.first(where: { $0.id == preview }), let url = item.url, !compact {
      VStack(spacing: 6) {
        IslandPreview(url: url).id(preview).cornerRadius(10)
        HStack {
          Text(item.record.name).lineLimit(1).truncationMode(.middle)
          Spacer()
          IslandButton("返回暂存", "chevron.left", compact: true) { files.preview = nil }
        }
      }
    } else if compact {
      Button { model.activate("tray") } label: {
        VStack(alignment: .leading, spacing: 8) {
          if files.items.isEmpty { IslandEmpty(icon: "tray", text: "拖文件到刘海暂存") }
          else {
            ForEach(files.items.prefix(3)) { item in
              HStack {
                fileIcon(item).frame(width: 28, height: 28)
                Text(item.record.name).lineLimit(1).truncationMode(.middle)
                Spacer()
              }
            }
          }
        }.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading).contentShape(Rectangle())
      }
    } else {
      VStack(spacing: 10) {
        HStack {
          if files.tools.isEmpty {
            Text("移出不删原件 · 临时副本保留 24 小时").font(.caption).foregroundColor(IslandColor.muted)
          } else {
            ForEach(files.tools, id: \.rawValue) { option in
              IslandButton(option == .image ? "压缩图片" : option == .extract ? "解压 ZIP" : "压缩 ZIP", compact: true) {
                files.run(option)
              }
            }
            Text("结果保存在原件旁").font(.caption).foregroundColor(IslandColor.muted)
          }
          Spacer()
          if files.busy { ProgressView().controlSize(.small) }
          IslandButton("加入分组", compact: true) {
            if model.workspace.add("", files: files.selected) { model.activate("native.workspace") }
            else { model.notify("当前分组已满") }
          }.disabled(!chosen)
          IslandButton("粘贴", "doc.on.clipboard", compact: true) { files.paste() }
        }
        if chosen, (2...16).contains(files.urls.count), files.urls.allSatisfy({ UTType(filenameExtension: $0.pathExtension)?.conforms(to: .image) == true }) {
          IslandButton("拼接选中的图片", "rectangle.grid.2x2", color:IslandColor.mint, compact:true) {
            let urls = files.urls
            model.move(.rest)
            model.extensions.combine?(urls)
          }
        }
        if chosen, files.urls.count == 1, let url = files.urls.first,
          UTType(filenameExtension: url.pathExtension)?.conforms(to: .image) == true {
          HStack {
            ForEach(["提取文字", "编辑图片"], id: \.self) { title in
              IslandButton(title, color: IslandColor.mint, compact: true) {
                files.readImage { [weak model = model] data in
                  guard let model, model.usable, model.page == .detail("tray") else { return }
                  model.move(.rest)
                  model.extensions.editImage?(data, title == "提取文字")
                }
              }
            }
            Spacer()
          }
        }
        if files.items.isEmpty {
          IslandEmpty(icon: "tray.and.arrow.down", text: "拖文件到刘海，或粘贴文件和图片")
        } else {
          ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 10) {
              ForEach(files.items) { item in tile(item) }
            }.padding(.vertical, 1)
          }
        }
        HStack(spacing: 6) {
          Text("已选 \(files.selected.count) / \(files.items.count)").font(.caption).foregroundColor(IslandColor.muted)
          Spacer()
          IslandButton("移出", compact: true) { files.remove(files.selected) }.disabled(files.selected.isEmpty)
          IslandButton("预览", "eye", compact: true) { files.preview = files.selected.first }.disabled(!chosen || files.selected.count != 1)
          IslandButton("共享", "square.and.arrow.up", compact: true) { files.share() }.disabled(!chosen)
          IslandButton("隔空投送", "airplayaudio", compact: true) { files.airDrop(files.urls) }.disabled(!chosen)
          IslandButton("交给应用", color: IslandColor.mint, compact: true) { files.receive(files.urls, at: .application) }.disabled(!chosen)
        }
      }
    }
  }

  private func fileIcon(_ item: IslandTrayStore.File) -> some View {
    Group {
      if let url = item.url { Image(nsImage: NSWorkspace.shared.icon(forFile: url.path)).resizable().scaledToFit() }
      else { Image(systemName: "exclamationmark.triangle").foregroundColor(IslandColor.gold) }
    }
  }
  private func tile(_ item: IslandTrayStore.File) -> some View {
    let selected = files.selected.contains(item.id)
    return Button { files.toggle(item.id) } label: {
      VStack(spacing: 6) {
        fileIcon(item).frame(width: 45, height: 45)
        Text(item.record.name).font(.callout).lineLimit(1).truncationMode(.middle)
        Text(item.url == nil ? "已失效" : MacUnits.size(item.record.bytes) + (item.record.temporary ? " · 副本" : ""))
          .font(.caption).foregroundColor(IslandColor.muted)
      }.padding(8).frame(width: 120, height: 110).background(selected ? IslandColor.mint.opacity(0.1) : IslandColor.tile)
        .cornerRadius(12).overlay(RoundedRectangle(cornerRadius: 12).stroke(selected ? IslandColor.mint : .clear))
    }.overlay(alignment: .topTrailing) {
      Button { files.remove([item.id]) } label: {
        Image(systemName: "minus").font(.caption).padding(7).contentShape(Rectangle())
      }.help("移出暂存")
    }.onDrag {
      guard let url = item.url else { return NSItemProvider() }
      return NSItemProvider(object: url as NSURL)
    }.help(item.record.name)
  }
}

@available(macOS 12, *)
private struct IslandPreview: NSViewRepresentable {
  let url: URL
  func makeNSView(context: Context) -> QLPreviewView {
    let preview = QLPreviewView(frame: .zero, style: .compact)!
    preview.autostarts = true
    preview.previewItem = url as NSURL
    return preview
  }
  func updateNSView(_ view: QLPreviewView, context: Context) {}
  static func dismantleNSView(_ view: QLPreviewView, coordinator: ()) { view.close() }
}

@available(macOS 12, *)
struct IslandClipboard: View {
  let model: IslandModel
  @ObservedObject var history: ClipboardHistory
  @State private var search = ""
  var body: some View {
    VStack(spacing: 3) {
      IslandField(placeholder: "搜索文字或图片，↑ ↓ 选择，回车复制", text: $search, submit: history.copy)
        .onChange(of: search) { value in history.search(value) }
      ClipboardView(history: history)
      if let text = history.current?.text, text.utf16.count <= 4000 { IslandTextActions(model: model, text: text) }
    }
  }
}
