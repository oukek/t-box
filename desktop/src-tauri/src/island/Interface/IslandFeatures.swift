import SwiftUI

@available(macOS 12, *)
@MainActor
enum IslandFeatures {
  static func install(_ registry: IslandRegistry) {
    registry.register(
      .init("text", "智能处理", "wand.and.stars") { model, compact in
        if compact {
          Text("颜色、算式、链接、JSON 与时间戳").foregroundColor(IslandColor.muted).font(.caption)
          IslandButton("粘贴或拖入文字", "text.viewfinder", color: IslandColor.mint) {
            model.activate("native.text")
          }
        } else {
          IslandTextTools(model: model)
        }
      })
    registry.register(
      .init("workspace", "临时工作区", "tray.full") { model, compact in
        IslandWorkspaceView(model: model, store: model.workspace, compact: compact)
      })
    registry.register(
      .init("translate", "即时翻译", "character.book.closed") { model, compact in
        if compact {
          IslandButton("翻译文字", "character.book.closed", color: IslandColor.mint) {
            model.activate("native.translate")
          }
          IslandButton("截图翻译", "viewfinder") { model.choose?(CaptureShortcut.translate.rawValue) }
        } else {
          IslandTranslate(model)
        }
      })
    registry.register(
      .init("mirror", "窗口钉住", "macwindow") { model, compact in
        IslandMirrorView(service: model.mirror, model: model, compact: compact)
      })
    registry.register(
      .init("meeting", "会议助手", "video") { model, compact in
        IslandMeeting(model: model, compact: compact)
      })
    registry.register(
      .init("context", "当前应用", "square.stack") { model, _ in
        IslandContext(model: model)
      })
    registry.register(
      .init("developer", "开发者工具", "terminal") { model, compact in
        IslandDeveloper(model: model, compact: compact)
      })
  }
}

@available(macOS 12, *)
struct IslandMeeting: View {
  @ObservedObject var model: IslandModel
  var compact: Bool
  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      if let meeting = model.activities.meeting {
        Text(model.preferences.privateAlerts ? "会议" : meeting.title).lineLimit(1)
        IslandButton("查看会议", "calendar", compact: true) { model.activate("today") }
      }
      HStack {
        if let start = model.meetingStart {
          Text(start, style: .timer).monospacedDigit().foregroundColor(IslandColor.mint)
        }
        IslandButton(model.meetingStart == nil ? "开始会议计时" : "结束计时", "timer", compact: true) {
          model.meetingStart = model.meetingStart == nil ? Date() : nil
          model.refreshOverview()
        }
      }
      LazyVGrid(columns: [GridItem(.adaptive(minimum: 100))]) {
        ForEach(["compose", "camera", "prompter", "today"], id: \.self) { key in
          if model.shortcutCatalog.contains(where: { $0.id == key }) {
            IslandButton(model.module(key).title, model.module(key).icon, compact: true) {
              model.activate(key)
            }
          }
        }
        if CaptureShortcut.supported {
          IslandButton("录屏设置", "video", compact: true) {
            model.choose?(CaptureShortcut.record.rawValue)
          }
        }
      }
    }
  }
}

@available(macOS 12, *)
struct IslandContext: View {
  @ObservedObject var model: IslandModel
  var body: some View {
    let id = model.extensions.frontmost ?? ""
    let app = NSRunningApplication.runningApplications(withBundleIdentifier: id).first
    VStack(alignment: .leading) {
      HStack {
        if let icon = app?.icon { Image(nsImage: icon).resizable().frame(width: 32, height: 32) }
        Text(app?.localizedName ?? "未选择应用").font(.headline)
      }
      Text(id).font(.caption).foregroundColor(IslandColor.muted).lineLimit(1)
      ScrollView {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 105))]) {
          ForEach(model.extensions.installed) { plugin in
            IslandButton(plugin.manifest.name, compact: true) { model.activate(plugin.shortcutID) }
          }
          ForEach(["capture", "tray", "clipboard", "native.mirror"], id: \.self) { key in
            IslandButton(model.module(key).title, compact: true) { model.activate(key) }
          }
        }
      }
      IslandButton("复制应用标识", compact: true) { model.copyText(id) }
    }
  }
}

@available(macOS 12, *)
struct IslandDeveloper: View {
  let model: IslandModel
  let compact: Bool
  @State private var value = ""
  var body: some View {
    VStack(alignment: .leading) {
      if !compact {
        IslandEditor(placeholder: "输入 JSON、Base64 或原始文本", text: $value, limit: 12000)
        HStack {
          IslandButton("Base64 编码", compact: true) {
            value = Data(value.utf8).base64EncodedString()
          }
          IslandButton("解码", compact: true) {
            if let data = Data(base64Encoded: value), let text = String(data: data, encoding: .utf8)
            {
              value = text
            } else {
              model.notify("需要有效的 UTF-8 Base64 内容")
            }
          }
          ForEach(IslandText.suggestions(value), id: \.0) { name, result in
            IslandButton(name, compact: true) { value = result }
          }
        }.disabled(value.utf8.count > 16000)
      }
      IslandButton("复制 UUID", "number", compact: true) { model.copyText(UUID().uuidString) }
      IslandButton("复制 Unix 时间", "clock", compact: true) {
        model.copyText(String(Int(Date().timeIntervalSince1970)))
      }
      if compact {
        IslandButton("JSON 与 Base64", "terminal", compact: true) {
          model.activate("native.developer")
        }
        IslandButton("管理开发插件", "puzzlepiece.extension", compact: true) { model.choose?("plugins") }
      } else {
        IslandButton("复制结果", "doc.on.doc", color: IslandColor.mint) { model.copyText(value) }
      }
    }
  }
}
