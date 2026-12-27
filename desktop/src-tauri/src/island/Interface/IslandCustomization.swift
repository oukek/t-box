import SwiftUI
import UniformTypeIdentifiers

@available(macOS 12, *)
struct IslandCustomization: View {
  @ObservedObject var model: IslandModel
  @ObservedObject var editor: IslandLayoutDraft
  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      HStack(spacing: 9) {
        Text("自定灵动岛").font(.system(size: 16, weight: .semibold))
        Spacer()
        IslandButton("取消", compact: true) { model.back() }
        IslandButton("完成", color: IslandColor.mint) { model.save(editor.draft) }
          .disabled(editor.draft.layout.stacks.allSatisfy { $0.isEmpty })
      }
      HStack {
        let names = ["模块布局", "快捷操作", "行为与隐私", "场景与手势"]
        ForEach(Array(names.enumerated()), id: \.offset) { i, name in
          IslandButton(name, color: editor.tab == i ? IslandColor.mint : nil, compact: true) { editor.tab = i }
        }
        Spacer()
        check("启用灵动岛", value: $editor.draft.enabled)
      }
      if editor.tab == 0 { layout }
      else if editor.tab == 1 { actions }
      else if editor.tab == 3 { IslandSceneEditor(model: model, editor: editor) }
      else { behavior }
      Spacer(minLength: 0)
    }.padding(.horizontal, 23).padding(.top, 26).padding(.bottom, 17)
  }

  private var layout: some View {
    VStack(alignment: .leading, spacing: 9) {
      HStack {
        Text("拖动模块到任意一栏，或点选栏标题后点击模块添加。拖动预览可调整顺序。")
          .font(.caption).foregroundColor(IslandColor.muted)
        Spacer()
        IslandButton("恢复默认布局", compact: true) {
          editor.draft.stacks = IslandPreferences().layout.stacks
          model.refreshOverview()
        }
      }
      ScrollView {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 128), spacing: 6)], spacing: 6) {
          ForEach(model.catalog) { item in
            let used = model.columns.contains(item.id)
            Button { model.arrange(item.id, column: editor.slot) } label: {
              HStack(spacing: 6) {
                Image(systemName: item.icon).frame(width: 16)
                Text(item.title).lineLimit(1)
                Spacer(minLength: 1)
                if used { Image(systemName: "checkmark").font(.caption) }
              }.font(.system(size: 12)).padding(.horizontal, 8).frame(height: 28)
                .foregroundColor(used ? IslandColor.mint : .white)
                .background(used ? IslandColor.mint.opacity(0.11) : IslandColor.tile).cornerRadius(7)
            }.onDrag { editor.drag(item.id) }
              .help(item.title + " · 高度 " + String(Int(IslandLayout.height(item.id))) + " pt")
          }
        }
      }.frame(height: 130)
      IslandBoard(model: model, editing: true)
    }
  }

  private var actions: some View {
    VStack(alignment: .leading, spacing: 13) {
      HStack {
        Text("按选中顺序显示，最多 6 个").foregroundColor(IslandColor.muted)
        Spacer()
        Text("\(editor.draft.shortcuts.count) / 6").monospacedDigit()
      }
      grid(model.shortcutCatalog)
    }
  }

  private func grid(_ choices: [IslandModule]) -> some View {
    ScrollView {
      LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: 4), spacing: 8) {
        ForEach(choices) { choice in
          let index = editor.draft.shortcuts.firstIndex(of: choice.id)
          let selected = index != nil
          Button {
            if let index { editor.draft.shortcuts.remove(at: index) }
            else if editor.draft.shortcuts.count < 6 { editor.draft.shortcuts.append(choice.id) }
          } label: {
            HStack(spacing: 7) {
              Image(systemName: choice.icon).frame(width: 16)
              Text(choice.title).lineLimit(1).truncationMode(.tail)
              Spacer(minLength: 0)
              if let index {
                Text(String(index + 1)).font(.caption.monospacedDigit())
              }
            }.padding(.horizontal, 9).frame(height: 34).foregroundColor(selected ? IslandColor.mint : .white.opacity(0.88))
              .background(selected ? IslandColor.mint.opacity(0.11) : IslandColor.tile).cornerRadius(8).contentShape(Rectangle())
          }.disabled(index == nil && editor.draft.shortcuts.count >= 6)
        }
      }
    }
  }
  private var behavior: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 14) {
        HStack { check("悬停展开摘要", value: $editor.draft.hover); Spacer(); check("减少动态效果", value: $editor.draft.reduceMotion) }
        interval("悬停", value: $editor.draft.hoverDelay, values: [100, 150, 300, 500])
        interval("收回", value: $editor.draft.leaveDelay, values: [150, 240, 400, 800])
        Divider()
        HStack { check("实时活动和提醒", value: $editor.draft.activities); Spacer(); check("显示次活动气泡", value: $editor.draft.showSecondary) }
        HStack { check("提醒隐藏正文", value: $editor.draft.privateAlerts); Spacer(); check("全屏时隐藏", value: $editor.draft.hideFullScreen) }
        check("显示输出音量变化（保留系统提示）", value: $editor.draft.showVolume)
        Text("锁屏、睡眠、镜像显示和方舟取景时始终隐藏。相机、麦克风、蓝牙与播放器均按需开启。")
          .font(.caption).foregroundColor(IslandColor.muted)
      }.padding(.vertical, 4)
    }
  }
  private func interval(_ name: String, value: Binding<Int>, values: [Int]) -> some View {
    HStack {
      Text(name + "延时").foregroundColor(IslandColor.muted)
      Spacer()
      ForEach(values, id: \.self) { wait in
        IslandButton("\(wait) ms", color: value.wrappedValue == wait ? IslandColor.mint : nil, compact: true) { value.wrappedValue = wait }
      }
    }.disabled(!editor.draft.hover)
  }
  private func check(_ title: String, value: Binding<Bool>) -> some View {
    Button { value.wrappedValue.toggle() } label: {
      Label(title, systemImage: value.wrappedValue ? "checkmark.circle.fill" : "circle")
        .foregroundColor(value.wrappedValue ? IslandColor.mint : IslandColor.muted).contentShape(Rectangle())
    }.accessibilityValue(value.wrappedValue ? "已开启" : "已关闭")
  }
}
