import SwiftUI

@available(macOS 12, *)
struct IslandSceneEditor: View {
  @ObservedObject var model: IslandModel
  @ObservedObject var editor: IslandLayoutDraft
  @State private var name = ""
  @State private var condition = "manual"
  @State private var gesture = "double"
  private var scenes: IslandScenes { editor.draft.scenes ?? IslandScenes() }
  private var options: [(String, String)] {
    var choices = [
      ("manual", "手动"), ("music", "播放音乐"), ("meeting", "会议中"), ("night", "夜间"), ("external", "外接屏"),
    ]
    if let id = model.extensions.frontmost {
      choices.append(
        (
          "app:" + id,
          "前台 · "
            + (NSRunningApplication.runningApplications(withBundleIdentifier: id).first?
              .localizedName ?? id)
        ))
    }
    return choices
  }
  private var actions: [IslandModule] {
    [
      IslandModule("", "默认", "arrow.uturn.backward"), IslandModule("play", "播放或暂停", "playpause"),
      IslandModule("next", "下一首", "forward"), IslandModule("previous", "上一首", "backward"),
      IslandModule("louder", "音量＋", "speaker.wave.3"),
      IslandModule("softer", "音量－", "speaker.wave.1"),
      IslandModule("expand", "展开", "arrow.down"), IslandModule("collapse", "收起", "arrow.up"),
    ] + model.shortcutCatalog
  }
  private func change(_ body: (inout IslandScenes) -> Void) {
    var next = scenes
    body(&next)
    editor.draft.scenes = next
  }
  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 12) {
        Text("保存当前三栏布局 · 自动匹配时优先采用第一项").foregroundColor(IslandColor.muted)
        HStack {
          IslandField(placeholder: "场景名称", text: $name, submit: {})
          ForEach(options, id: \.0) { key, label in
            IslandButton(label, color: key == condition ? IslandColor.mint : nil, compact: true) {
              condition = key
            }
          }
          IslandButton("保存布局", color: IslandColor.mint) {
            change {
              $0.items.append(
                .init(
                  name: String(name.prefix(20)), condition: condition,
                  stacks: editor.draft.layout.stacks))
            }
            name = ""
          }.disabled(
            name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || scenes.items.count >= 12
          )
        }
        IslandButton("自动匹配", "wand.and.stars", color: scenes.fixed == nil ? IslandColor.mint : nil)
        { change { $0.fixed = nil } }
        ForEach(scenes.items) { item in
          HStack {
            Text(item.name)
            Text(options.first { $0.0 == item.condition }?.1 ?? item.condition).foregroundColor(
              IslandColor.muted)
            Spacer()
            IslandButton("固定", color: scenes.fixed == item.id ? IslandColor.mint : nil) {
              change { $0.fixed = item.id }
            }
            IslandButton("载入到布局") {
              editor.draft.stacks = item.stacks
              editor.tab = 0
              model.refreshOverview()
            }
            IslandButton("更新为当前布局") {
              change { next in
                if let i = next.items.firstIndex(where: { $0.id == item.id }) {
                  next.items[i].stacks = editor.draft.layout.stacks
                }
              }
            }
            IslandButton("移除") {
              change { next in
                next.items.removeAll { $0.id == item.id }
                if next.fixed == item.id { next.fixed = nil }
              }
            }
          }
        }
        Divider()
        Text("刘海顶部手势 · 选中手势后指定操作").foregroundColor(IslandColor.muted)
        HStack {
          ForEach(
            [
              ("double", "双击"), ("up", "向上滚动"), ("down", "向下滚动"), ("left", "向左滑动"),
              ("right", "向右滑动"), ("shiftUp", "⇧ 上滚"), ("shiftDown", "⇧ 下滚"),
            ], id: \.0
          ) { id, title in
            IslandButton(title, color: gesture == id ? IslandColor.mint : nil) { gesture = id }
          }
        }
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 140))]) {
          ForEach(actions) { item in
            IslandButton(
              item.title, item.icon,
              color: (scenes.gestures[gesture] ?? "") == item.id ? IslandColor.mint : nil,
              compact: true
            ) {
              change { $0.gestures[gesture] = item.id.isEmpty ? nil : item.id }
            }
          }
        }
      }
    }
  }
}
