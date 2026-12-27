import SwiftUI

@available(macOS 12, *)
extension IslandModel {
  func copyText(_ value: String) {
    guard usable, !value.isEmpty else { return }
    NSPasteboard.general.clearContents()
    notify(NSPasteboard.general.setString(value, forType: .string) ? "已复制" : "复制失败")
  }
  func receiveText(_ value: String, target: IslandDrop) {
    guard usable, page == .drop else { return }
    guard value.utf16.count <= 4000 else {
      move(.home)
      notify("一次最多处理 4000 个字符")
      return
    }
    switch target {
    case .shelf:
      move(.detail("native.workspace"))
      if !workspace.add(value) { notify("当前分组已满") }
    case .application, .airDrop:
      input = value
      move(.detail(target == .application ? "native.text" : "native.translate"))
    }
  }
}

@available(macOS 12, *)
struct IslandTextActions: View {
  @ObservedObject var model: IslandModel
  let text: String
  var body: some View {
    ScrollView(.horizontal, showsIndicators: false) {
      HStack {
        IslandButton("翻译", "character.book.closed", color: IslandColor.mint, compact: true) {
          model.input = text
          model.move(.detail("native.translate"))
        }
        IslandButton("暂存", "tray", compact: true) {
          if model.workspace.add(text) {
            model.activate("native.workspace")
          } else {
            model.notify("当前分组已满或文字过长")
          }
        }
        ForEach(model.receivers(text)) { item in
          IslandButton(item.title, item.icon, compact: true) { model.deliver(text, to: item.id) }
        }
        IslandButton("二维码", "qrcode", compact: true) {
          let account = model.account
          Task {
            let result = await Task.detached(priority: .userInitiated) { IslandText.qr(text) }.value
            guard model.account == account, model.usable,
              model.page == .detail("clipboard") || model.page == .detail("native.text")
            else { return }
            guard let result else {
              model.notify("文本太长，无法生成二维码")
              return
            }
            model.move(.rest)
            model.extensions.editImage?(result, false)
          }
        }
        ForEach(IslandText.suggestions(text), id: \.0) { label, result in
          IslandButton("复制" + label + " · " + String(result.prefix(25)), compact: true) {
            model.copyText(result)
          }
        }
      }
    }.frame(height: 32)
  }
}

@available(macOS 12, *)
struct IslandTextTools: View {
  @ObservedObject var model: IslandModel
  var body: some View {
    VStack(alignment: .leading) {
      IslandEditor(placeholder: "拖入或粘贴文字、链接、算式、时间戳、颜色或 JSON", text: $model.input, limit: 4000)
      if !model.input.isEmpty { IslandTextActions(model: model, text: model.input) }
      HStack {
        IslandButton("剪贴板历史", "doc.on.clipboard") { model.activate("clipboard") }
        IslandButton("粘贴文字", "doc.on.clipboard.fill") {
          if let text = NSPasteboard.general.string(forType: .string), text.utf16.count <= 4000 {
            model.input = text
          } else {
            model.notify("请复制不超过 4000 字的文字")
          }
        }
        Spacer()
        IslandButton("复制") { model.copyText(model.input) }.disabled(model.input.isEmpty)
      }
    }
  }
}

@available(macOS 12, *)
struct IslandTranslate: View {
  let model: IslandModel
  @StateObject private var service: CaptureTranslation
  init(_ model: IslandModel) {
    self.model = model
    _service = StateObject(wrappedValue: CaptureTranslation(model.extensions.translation))
  }
  var body: some View {
    TranslationPanel(model: service, copy: model.copyText, close: model.back)
      .onAppear {
        service.source = model.input
        service.check()
      }
      .onDisappear { service.cancel() }
  }
}

@available(macOS 12, *)
struct IslandWorkspaceView: View {
  let model: IslandModel
  @ObservedObject var store: IslandWorkspace
  var compact: Bool
  var body: some View {
    let group = store.group
    let clips = store.groups[group]
    VStack(alignment: .leading) {
      HStack {
        ForEach(0..<3, id: \.self) { i in
          IslandButton(
            ["收集", "工作", "稍后"][i], color: i == group ? IslandColor.mint : nil, compact: true
          ) { store.group = i }
        }
        if !compact {
          Spacer()
          IslandButton("新内容保留 \(store.days) 天", compact: true) {
            store.days = store.days == 1 ? 7 : 1
          }
        }
      }
      if compact {
        Text("本次会话 · \(clips.count) 项").foregroundColor(IslandColor.muted)
        Spacer()
      } else {
        Text("退出或换账号后清空分组，文件仍按暂存区规则保留").font(.caption).foregroundColor(IslandColor.muted)
        ScrollView {
          ForEach(Array(clips.enumerated()), id: \.element.id) { i, clip in
            HStack {
              Text(clip.files.isEmpty ? clip.text : "暂存文件 · \(clip.files.count) 项").lineLimit(2)
              Spacer()
              IslandButton("上移", "arrow.up", compact: true, iconOnly: true) {
                if i > 0 { store.groups[group].swapAt(i, i - 1) }
              }.disabled(i == 0)
              IslandButton("使用", compact: true) {
                if clip.files.isEmpty {
                  model.input = clip.text
                  model.move(.detail("native.text"))
                } else {
                  openFiles(clip.files)
                }
              }
              IslandButton("移除", "minus.circle", compact: true, iconOnly: true) {
                store.groups[group].removeAll { $0.id == clip.id }
              }
            }
          }
        }
      }
      HStack {
        IslandButton("收集文字", compact: true) { model.activate("native.text") }
        IslandButton("文件暂存", compact: true) { model.activate("tray") }
        if !compact {
          IslandButton("复制全部文字", compact: true) {
            model.copyText(clips.map(\.text).filter { !$0.isEmpty }.joined(separator: "\n"))
          }
          IslandButton("选择全部文件", compact: true) { openFiles(Set(clips.flatMap(\.files))) }
        }
      }
    }.onAppear { store.prune() }
  }
  private func openFiles(_ ids: Set<UUID>) {
    let valid = ids.intersection(model.files.items.map(\.id))
    guard !valid.isEmpty else {
      model.notify("文件已过期或被移出")
      return
    }
    model.activate("tray")
    model.files.selected = valid
  }
}
