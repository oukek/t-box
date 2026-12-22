import SwiftUI
import UniformTypeIdentifiers

@available(macOS 12, *)
struct IslandCustomization: View {
  @ObservedObject var model: IslandModel
  @ObservedObject var editor: IslandLayoutDraft
  @State private var token = UUID()
  @State private var highlighted: Int?
  private let positions = ["左侧", "中间", "右侧"]
  private let transfer = "com.ark.island.column"
  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      HStack(spacing: 9) {
        Text("自定灵动岛").font(.system(size: 16, weight: .semibold))
        Spacer()
        IslandButton("取消", compact: true) { model.back() }
        IslandButton("完成", color: IslandColor.mint) { model.save(editor.draft) }
      }
      HStack {
        ForEach(Array(["板块", "快捷操作", "行为与隐私"].enumerated()), id: \.offset) { i, name in
          IslandButton(name, color: editor.tab == i ? IslandColor.mint : nil, compact: true) { editor.tab = i }
        }
        Spacer()
        check("启用灵动岛", value: $editor.draft.enabled)
      }
      if editor.tab == 0 { layout }
      else if editor.tab == 1 { actions }
      else { behavior }
      Spacer(minLength: 0)
    }.padding(.horizontal, 23).padding(.top, 26).padding(.bottom, 17)
  }

  private var layout: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack(spacing: 10) {
        ForEach(positions.indices, id: \.self) { i in
          let key = editor.draft.columns[i]
          let module = model.module(key)
          let active = (highlighted ?? editor.slot) == i
          Button { editor.slot = i } label: {
            VStack(spacing: 8) {
              Text(positions[i]).font(.caption).foregroundColor(IslandColor.muted)
              Label(module.id == key ? module.title : "暂不可用", systemImage: module.icon)
                .font(.system(size: 14, weight: .medium)).lineLimit(1)
                .foregroundColor(active ? IslandColor.mint : .white)
            }.frame(maxWidth: .infinity).frame(height: 72).background(IslandColor.tile).cornerRadius(13)
              .overlay(RoundedRectangle(cornerRadius: 13).stroke(active ? IslandColor.mint : IslandColor.line))
          }.onDrag { drag(i) }
            .onDrop(of: [transfer], isTargeted: Binding(get: { highlighted == i }, set: { highlighted = $0 ? i : nil })) {
              drop($0, at: i)
            }
        }
      }
      HStack {
        Text("更换" + positions[editor.slot] + "板块")
        Spacer()
        Text("拖动上方板块，或点选已有板块互换").foregroundColor(IslandColor.muted)
      }.font(.callout)
      grid(model.catalog, shortcuts: false)
    }
  }

  private func drag(_ index: Int) -> NSItemProvider {
    let provider = NSItemProvider()
    let data = Data((token.uuidString + "." + String(index)).utf8)
    provider.registerDataRepresentation(forTypeIdentifier: transfer, visibility: .ownProcess) { done in done(data, nil); return nil }
    return provider
  }
  private func drop(_ values: [NSItemProvider], at target: Int) -> Bool {
    guard let value = values.first else { return false }
    _ = value.loadDataRepresentation(forTypeIdentifier: transfer) { data, _ in
      guard let data, let text = String(data: data, encoding: .utf8) else { return }
      DispatchQueue.main.async {
        guard model.page == .edit, model.editor === editor,
          let from = positions.indices.first(where: { text == token.uuidString + "." + String($0) }) else { return }
        editor.draft.columns.swapAt(from, target)
        editor.slot = target
        if from != target { NSHapticFeedbackManager.defaultPerformer.perform(.alignment, performanceTime: .now) }
      }
    }
    return true
  }
  private var actions: some View {
    VStack(alignment: .leading, spacing: 13) {
      HStack {
        Text("按选中顺序显示，最多 6 个").foregroundColor(IslandColor.muted)
        Spacer()
        Text("\(editor.draft.shortcuts.count) / 6").monospacedDigit()
      }
      grid(model.shortcutCatalog, shortcuts: true)
    }
  }

  private func grid(_ choices: [IslandModule], shortcuts: Bool) -> some View {
    ScrollView {
      LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: 4), spacing: 8) {
        ForEach(choices) { choice in
          let index = (shortcuts ? editor.draft.shortcuts : editor.draft.columns).firstIndex(of: choice.id)
          let selected = shortcuts ? index != nil : index == editor.slot
          Button {
            if shortcuts {
              if let index { editor.draft.shortcuts.remove(at: index) }
              else if editor.draft.shortcuts.count < 6 { editor.draft.shortcuts.append(choice.id) }
            } else { editor.draft.assign(choice.id, at: editor.slot) }
          } label: {
            HStack(spacing: 7) {
              Image(systemName: choice.icon).frame(width: 16)
              Text(choice.title).lineLimit(1).truncationMode(.tail)
              Spacer(minLength: 0)
              if let index {
                if shortcuts { Text(String(index + 1)).font(.caption.monospacedDigit()) }
                else if selected { Image(systemName: "checkmark").font(.caption) }
                else { Text("互换").font(.caption).foregroundColor(IslandColor.muted) }
              }
            }.padding(.horizontal, 9).frame(height: 34).foregroundColor(selected ? IslandColor.mint : .white.opacity(0.88))
              .background(selected ? IslandColor.mint.opacity(0.11) : IslandColor.tile).cornerRadius(8).contentShape(Rectangle())
          }.disabled(shortcuts && index == nil && editor.draft.shortcuts.count >= 6)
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
